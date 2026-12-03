const { Router } = require('express');
const metrics = require('../repo/metrics');
const entries = require('../repo/entries');
const { isDate, parseRange, HttpError } = require('../util');

const r = Router();
const TYPES = ['number', 'scale', 'boolean', 'text'];
// La pantalla pinta una escala como botones y muestra hasta 11 (p. ej. 0 a 10): el límite es el mismo (DEU-12)
const MAX_SCALE_VALUES = 11;
const MAX_ORDER_IDS = 200;
const TYPE_LABELS = { number: 'número', scale: 'escala', boolean: 'sí o no', text: 'texto' };

function validateMetric(body, existing) {
  const name = String(body.name || '').trim();
  if (!name) throw new HttpError(400, 'El nombre es obligatorio');
  if (!TYPES.includes(body.type)) throw new HttpError(400, `type debe ser uno de: ${TYPES.join(', ')}`);
  const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
  const min = num(body.min_value);
  const max = num(body.max_value);
  if (body.type === 'scale' && (min === null || max === null || min >= max)) {
    throw new HttpError(400, 'Una escala necesita mínimo y máximo (mínimo < máximo)');
  }
  // Una escala guardada antes del límite sigue editable (archivar, renombrar) mientras no cambie su rango
  const sameRange = existing && existing.type === 'scale' && existing.min_value === min && existing.max_value === max;
  if (body.type === 'scale' && max - min + 1 > MAX_SCALE_VALUES && !sameRange) {
    throw new HttpError(400, `Una escala admite hasta ${MAX_SCALE_VALUES} valores (por ejemplo, de 0 a 10)`);
  }
  return {
    name: name.slice(0, 60),
    type: body.type,
    unit: body.unit ? String(body.unit).slice(0, 20) : null,
    min_value: min,
    max_value: max,
    color: /^#[0-9a-fA-F]{6}$/.test(body.color || '') ? body.color : '#5b6ee1',
    sort_order: Number.isInteger(body.sort_order) ? body.sort_order : 0,
    archived: body.archived ? 1 : 0,
  };
}

function validateValue(metric, raw) {
  switch (metric.type) {
    case 'boolean':
      // Solo sí o no: antes cualquier otro valor se guardaba como "No" (DT-08)
      if (raw === true || raw === 'true' || raw === 1 || raw === '1') return '1';
      if (raw === false || raw === 'false' || raw === 0 || raw === '0') return '0';
      throw new HttpError(400, 'El valor debe ser sí o no');
    case 'number':
    case 'scale': {
      const n = Number(raw);
      if (Number.isNaN(n)) throw new HttpError(400, 'El valor debe ser numérico');
      if (metric.min_value !== null && n < metric.min_value) throw new HttpError(400, `Mínimo ${metric.min_value}`);
      if (metric.max_value !== null && n > metric.max_value) throw new HttpError(400, `Máximo ${metric.max_value}`);
      return String(n);
    }
    default:
      return String(raw ?? '').slice(0, 500);
  }
}

// Cambiar el tipo o el rango no reescribe los valores guardados: solo se permite si todos siguen
// siendo válidos con el tipo y el rango nuevos (DEU-10 y DEU-16). Si no, 409 con la primera fecha que no encaja.
function assertValuesFit(userId, existing, next) {
  const cambio = next.type !== existing.type ? 'el tipo' : 'el rango';
  for (const { date, value } of entries.valuesOf(userId, existing.id)) {
    try {
      validateValue(next, value);
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      throw new HttpError(409, `No se puede cambiar ${cambio}: el valor "${value}" del ${date} no es válido como ${TYPE_LABELS[next.type]} (${e.message}). Borrá o corregí los valores guardados antes de cambiarlo`);
    }
  }
}

r.get('/', (req, res) => {
  res.json(metrics.list(req.user.id, { all: req.query.all === '1' }));
});

r.post('/', (req, res) => {
  res.status(201).json(metrics.create(req.user.id, validateMetric(req.body)));
});

// Reordenar de una vez: PUT /api/metrics/order  { ids: [3, 1, 2] } → sort_order = posición (DEU-13).
// Va antes de /:id. Una sola transacción: si un id no es del usuario → 404 y no cambia nada.
r.put('/order', (req, res) => {
  const ids = req.body.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_ORDER_IDS || !ids.every((n) => Number.isInteger(n) && n > 0)) {
    throw new HttpError(400, 'ids debe ser una lista de ids de métricas');
  }
  if (new Set(ids).size !== ids.length) throw new HttpError(400, 'ids no puede repetir métricas');
  if (!metrics.reorder(req.user.id, ids)) throw new HttpError(404, 'Métrica no encontrada');
  res.json(metrics.list(req.user.id, { all: true }));
});

r.put('/:id', (req, res) => {
  const existing = metrics.get(req.user.id, req.params.id);
  if (!existing) throw new HttpError(404, 'Métrica no encontrada');
  const next = validateMetric({ ...existing, ...req.body }, existing);
  const cambiaRango = next.min_value !== existing.min_value || next.max_value !== existing.max_value;
  if (next.type !== existing.type || cambiaRango) assertValuesFit(req.user.id, existing, next);
  res.json(metrics.update(req.user.id, existing.id, next));
});

r.delete('/:id', (req, res) => {
  if (!metrics.remove(req.user.id, req.params.id)) throw new HttpError(404, 'Métrica no encontrada');
  res.status(204).end();
});

// Registros de todas las métricas en un rango: GET /api/metrics/entries?from&to
r.get('/entries', (req, res) => {
  res.json(entries.list(req.user.id, parseRange(req.query)));
});

// Upsert de un valor para un día: PUT /api/metrics/:id/entries/:date  { value }
r.put('/:id/entries/:date', (req, res) => {
  const metric = metrics.get(req.user.id, req.params.id);
  if (!metric) throw new HttpError(404, 'Métrica no encontrada');
  if (!isDate(req.params.date)) throw new HttpError(400, 'Fecha inválida');
  const value = validateValue(metric, req.body.value);
  res.json(entries.upsert(req.user.id, metric.id, req.params.date, value));
});

r.delete('/:id/entries/:date', (req, res) => {
  // Solo valores de métricas propias: antes borraba por metric_id sin comprobar el dueño (IDOR)
  if (!entries.remove(req.user.id, req.params.id, req.params.date)) throw new HttpError(404, 'Registro no encontrado');
  res.status(204).end();
});

module.exports = r;
