const { test } = require('node:test');
const assert = require('node:assert/strict');
const { api, db, otherApi } = require('./helpers');

// Los tests de este archivo comparten la tabla de métricas y se ejecutan en orden.

test('una base nueva trae las 3 métricas iniciales en orden (US5-1, FR-025)', async () => {
  const { body } = await api.get('/api/metrics').expect(200);
  assert.deepEqual(
    body.map(({ name, type, unit, min_value, max_value, sort_order }) => ({ name, type, unit, min_value, max_value, sort_order })),
    [
      { name: 'Calidad del sueño', type: 'scale', unit: null, min_value: 1, max_value: 5, sort_order: 0 },
      { name: 'Energía al despertar', type: 'scale', unit: null, min_value: 1, max_value: 5, sort_order: 1 },
      { name: 'Cafés', type: 'number', unit: 'tazas', min_value: 0, max_value: null, sort_order: 2 },
    ],
  );
});

test('nombre vacío o tipo inválido → 400 (US5-2, FR-016)', async () => {
  let res = await api.post('/api/metrics').send({ name: '   ', type: 'text' }).expect(400);
  assert.equal(res.body.error, 'El nombre es obligatorio');
  res = await api.post('/api/metrics').send({ name: 'Ánimo', type: 'emoji' }).expect(400);
  assert.equal(res.body.error, 'type debe ser uno de: number, scale, boolean, text');
});

test('una escala necesita mínimo < máximo (US5-2, FR-017)', async () => {
  const msg = 'Una escala necesita mínimo y máximo (mínimo < máximo)';
  for (const body of [
    { name: 'A', type: 'scale' },
    { name: 'A', type: 'scale', min_value: 5, max_value: 5 },
    { name: 'A', type: 'scale', min_value: 5, max_value: 1 },
  ]) {
    const res = await api.post('/api/metrics').send(body).expect(400);
    assert.equal(res.body.error, msg);
  }
});

test('crear recorta nombre (60) y unidad (20) y usa el color por defecto si no es válido (FR-016)', async () => {
  const { body } = await api.post('/api/metrics').send({
    name: 'n'.repeat(80), type: 'number', unit: 'u'.repeat(30), color: 'rojo',
  }).expect(201);
  assert.equal(body.name.length, 60);
  assert.equal(body.unit.length, 20);
  assert.equal(body.color, '#5b6ee1');
  assert.equal(body.archived, 0);
});

test('crear acepta un color #RRGGBB válido', async () => {
  const { body } = await api.post('/api/metrics').send({ name: 'Leer', type: 'boolean', color: '#7fd3a8' }).expect(201);
  assert.equal(body.color, '#7fd3a8');
});

test('archivar oculta la métrica salvo con ?all=1, y restaurar la devuelve (US5-7, FR-018)', async () => {
  const { body: m } = await api.post('/api/metrics').send({ name: 'Archivable', type: 'text' }).expect(201);
  await api.put(`/api/metrics/${m.id}`).send({ archived: 1 }).expect(200);

  let active = (await api.get('/api/metrics').expect(200)).body;
  assert.ok(!active.some((x) => x.id === m.id));
  const all = (await api.get('/api/metrics').query({ all: '1' }).expect(200)).body;
  assert.equal(all.find((x) => x.id === m.id).archived, 1);

  await api.put(`/api/metrics/${m.id}`).send({ archived: 0 }).expect(200);
  active = (await api.get('/api/metrics').expect(200)).body;
  assert.ok(active.some((x) => x.id === m.id));
});

test('editar conserva los campos no enviados', async () => {
  const { body: m } = await api.post('/api/metrics').send({ name: 'Pasos', type: 'number', unit: 'k', color: '#6fc8de' }).expect(201);
  const { body } = await api.put(`/api/metrics/${m.id}`).send({ name: 'Pasos diarios' }).expect(200);
  assert.equal(body.name, 'Pasos diarios');
  assert.equal(body.unit, 'k');
  assert.equal(body.color, '#6fc8de');
});

test('sort_order persiste y define el orden (US5-6, FR-020)', async () => {
  const active = (await api.get('/api/metrics').expect(200)).body;
  const reversed = [...active].reverse();
  for (const [i, m] of reversed.entries()) {
    await api.put(`/api/metrics/${m.id}`).send({ sort_order: i }).expect(200);
  }
  const after = (await api.get('/api/metrics').expect(200)).body;
  assert.deepEqual(after.map((m) => m.id), reversed.map((m) => m.id));
});

test('una escala admite hasta 11 valores; más → 400 al crear y al editar (DEU-12)', async () => {
  const msg = 'Una escala admite hasta 11 valores (por ejemplo, de 0 a 10)';
  const { body: ok } = await api.post('/api/metrics').send({ name: 'Diez', type: 'scale', min_value: 0, max_value: 10 }).expect(201);
  assert.equal(ok.max_value, 10);
  let res = await api.post('/api/metrics').send({ name: 'Doce', type: 'scale', min_value: 0, max_value: 11 }).expect(400);
  assert.equal(res.body.error, msg);
  res = await api.put(`/api/metrics/${ok.id}`).send({ min_value: 1, max_value: 20 }).expect(400);
  assert.equal(res.body.error, msg);
  // Un número no tiene ese límite
  await api.post('/api/metrics').send({ name: 'Pasos grandes', type: 'number', min_value: 0, max_value: 50000 }).expect(201);
});

test('una escala guardada antes del límite se puede archivar y renombrar sin cambiar su rango (DEU-12)', async () => {
  const id = Number(db.prepare("INSERT INTO metrics (user_id, name, type, min_value, max_value) VALUES (1, 'Heredada', 'scale', 1, 20)").run().lastInsertRowid);
  await api.put(`/api/metrics/${id}`).send({ archived: 1 }).expect(200);
  await api.put(`/api/metrics/${id}`).send({ name: 'Heredada 2', min_value: 1, max_value: 20 }).expect(200);
  await api.put(`/api/metrics/${id}`).send({ max_value: 30 }).expect(400);
  await api.put(`/api/metrics/${id}`).send({ max_value: 8 }).expect(200);
});

test('PUT /order reordena de una vez: sort_order = posición (DEU-13)', async () => {
  const before = (await api.get('/api/metrics').expect(200)).body;
  const ids = [...before].reverse().map((m) => m.id);
  const { body } = await api.put('/api/metrics/order').send({ ids }).expect(200);
  assert.deepEqual(body.filter((m) => ids.includes(m.id)).map((m) => [m.id, m.sort_order]), ids.map((id, i) => [id, i]));
  const after = (await api.get('/api/metrics').expect(200)).body;
  assert.deepEqual(after.map((m) => m.id), ids);
});

test('PUT /order con un id inexistente → 404 y no cambia nada: es atómico (DEU-13)', async () => {
  const before = (await api.get('/api/metrics').expect(200)).body;
  const ids = [...before].reverse().map((m) => m.id);
  const res = await api.put('/api/metrics/order').send({ ids: [...ids, 999999] }).expect(404);
  assert.equal(res.body.error, 'Métrica no encontrada');
  const after = (await api.get('/api/metrics').expect(200)).body;
  assert.deepEqual(after.map((m) => [m.id, m.sort_order]), before.map((m) => [m.id, m.sort_order]));
});

test('PUT /order con ids mal formados o repetidos → 400 (DEU-13)', async () => {
  const { id } = (await api.get('/api/metrics').expect(200)).body[0];
  for (const ids of [undefined, [], 'a', [1.5], [-1], ['x'], [id, id]]) {
    await api.put('/api/metrics/order').send({ ids }).expect(400);
  }
});

test('PUT /order con ids de otra persona → 404 y no cambia su orden (DEU-13)', async () => {
  const mine = (await api.get('/api/metrics').expect(200)).body.map((m) => m.id);
  const theirs = (await otherApi.get('/api/metrics').expect(200)).body;
  await api.put('/api/metrics/order').send({ ids: [mine[0], theirs[0].id] }).expect(404);
  await otherApi.put('/api/metrics/order').send({ ids: [mine[0]] }).expect(404);
  const after = (await otherApi.get('/api/metrics').expect(200)).body;
  assert.deepEqual(after.map((m) => [m.id, m.sort_order]), theirs.map((m) => [m.id, m.sort_order]));
});

test('editar o eliminar una métrica inexistente → 404', async () => {
  let res = await api.put('/api/metrics/9999').send({ name: 'x' }).expect(404);
  assert.equal(res.body.error, 'Métrica no encontrada');
  res = await api.delete('/api/metrics/9999').expect(404);
  assert.equal(res.body.error, 'Métrica no encontrada');
});

test('cambiar el tipo con valores incompatibles → 409 y la métrica no cambia (DEU-10)', async () => {
  const { body: m } = await api.post('/api/metrics').send({ name: 'Notas', type: 'text' }).expect(201);
  await api.put(`/api/metrics/${m.id}/entries/2026-09-01`).send({ value: 'dormí bien' }).expect(200);

  const res = await api.put(`/api/metrics/${m.id}`).send({ type: 'number' }).expect(409);
  assert.match(res.body.error, /No se puede cambiar el tipo: el valor "dormí bien" del 2026-09-01 no es válido como número/);

  const after = (await api.get('/api/metrics').query({ all: '1' }).expect(200)).body.find((x) => x.id === m.id);
  assert.equal(after.type, 'text');
  const kept = (await api.get('/api/metrics/entries').query({ from: '2026-09-01', to: '2026-09-01' }).expect(200)).body;
  assert.ok(kept.some((e) => e.metric_id === m.id && e.value === 'dormí bien'));
});

test('cambiar el tipo con valores compatibles → 200 (DEU-10)', async () => {
  const { body: m } = await api.post('/api/metrics').send({ name: 'Conteo', type: 'number' }).expect(201);
  await api.put(`/api/metrics/${m.id}/entries/2026-09-01`).send({ value: 3 }).expect(200);
  await api.put(`/api/metrics/${m.id}/entries/2026-09-02`).send({ value: 5 }).expect(200);

  // número → escala 1..5: los valores caben
  let res = await api.put(`/api/metrics/${m.id}`).send({ type: 'scale', min_value: 1, max_value: 5 }).expect(200);
  assert.equal(res.body.type, 'scale');
  // cualquier tipo → texto: siempre cabe
  res = await api.put(`/api/metrics/${m.id}`).send({ type: 'text' }).expect(200);
  assert.equal(res.body.type, 'text');
});

test('cambiar el tipo a una escala cuyo rango deja fuera un valor guardado → 409 (DEU-10)', async () => {
  const { body: m } = await api.post('/api/metrics').send({ name: 'Cafés extra', type: 'number' }).expect(201);
  await api.put(`/api/metrics/${m.id}/entries/2026-09-01`).send({ value: 9 }).expect(200);
  const res = await api.put(`/api/metrics/${m.id}`).send({ type: 'scale', min_value: 1, max_value: 5 }).expect(409);
  assert.match(res.body.error, /Máximo 5/);
});

test('cambiar el tipo de una métrica sin valores, o sin cambiar el tipo, no se bloquea (DEU-10)', async () => {
  const { body: m } = await api.post('/api/metrics').send({ name: 'Vacía', type: 'text' }).expect(201);
  await api.put(`/api/metrics/${m.id}`).send({ type: 'boolean' }).expect(200);
  await api.put(`/api/metrics/${m.id}/entries/2026-09-01`).send({ value: 1 }).expect(200);
  await api.put(`/api/metrics/${m.id}`).send({ name: 'Vacía 2' }).expect(200);
});

test('achicar el rango de una escala que deja fuera un valor guardado → 409 y el rango no cambia (DEU-16)', async () => {
  const { body: m } = await api.post('/api/metrics').send({ name: 'Energía', type: 'scale', min_value: 1, max_value: 10 }).expect(201);
  await api.put(`/api/metrics/${m.id}/entries/2026-09-01`).send({ value: 8 }).expect(200);

  const res = await api.put(`/api/metrics/${m.id}`).send({ max_value: 5 }).expect(409);
  assert.match(res.body.error, /No se puede cambiar el rango: el valor "8" del 2026-09-01 no es válido como escala \(Máximo 5\)/);
  const after = (await api.get('/api/metrics').expect(200)).body.find((x) => x.id === m.id);
  assert.equal(after.max_value, 10);

  // un rango que todavía incluye los valores guardados se acepta
  await api.put(`/api/metrics/${m.id}`).send({ max_value: 8 }).expect(200);
});

test('subir el mínimo de un número por encima de un valor guardado → 409 (DEU-16)', async () => {
  const { body: m } = await api.post('/api/metrics').send({ name: 'Pasos', type: 'number', min_value: 0 }).expect(201);
  await api.put(`/api/metrics/${m.id}/entries/2026-09-01`).send({ value: 3 }).expect(200);
  const res = await api.put(`/api/metrics/${m.id}`).send({ min_value: 5 }).expect(409);
  assert.match(res.body.error, /No se puede cambiar el rango: .*Mínimo 5/);
});

test('cambiar el tipo de una métrica ajena → 404 aunque tenga valores incompatibles (DEU-10)', async () => {
  const { body: m } = await otherApi.post('/api/metrics').send({ name: 'Ajena', type: 'text' }).expect(201);
  await otherApi.put(`/api/metrics/${m.id}/entries/2026-09-01`).send({ value: 'hola' }).expect(200);
  await api.put(`/api/metrics/${m.id}`).send({ type: 'number' }).expect(404);
  const still = (await otherApi.get('/api/metrics').expect(200)).body.find((x) => x.id === m.id);
  assert.equal(still.type, 'text');
});
