import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MetricsComponent } from './metrics.component';
import { Metric, MetricEntry } from '../../core/api.service';
import { catIndex } from './metrics.component';
import { addDays, localDate } from '../../core/time';
import { ConfirmService } from '../../shared/confirm/confirm.service';

function metric(p: Partial<Metric>): Metric {
  return { id: 1, name: 'Calidad del sueño', type: 'scale', unit: null, min_value: 1, max_value: 5, color: '#5b6ee1', sort_order: 0, archived: 0, ...p };
}

describe('MetricsComponent', () => {
  let fixture: ComponentFixture<MetricsComponent>;
  let http: HttpTestingController;
  let el: HTMLElement;
  // Feature 014: el diálogo propio sustituye a confirm(); aquí se responde con un servicio falso
  const confirmFake = { ask: jasmine.createSpy('ask') };
  const today = localDate();

  const buttons = (text: string) => Array.from(el.querySelectorAll('button')).filter((b) => b.textContent!.trim() === text);
  const button = (text: string) => buttons(text)[0];
  const byLabel = (label: string) => el.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement;

  const flushMetrics = (metrics: Metric[]) => http.expectOne((r) => r.url === '/api/metrics' && r.method === 'GET').flush(metrics);
  const flushEntries = (entries: MetricEntry[] = []) => {
    http.expectOne((r) => r.url === '/api/metrics/entries').flush(entries);
    fixture.detectChanges();
  };
  const load = (metrics: Metric[], entries: MetricEntry[] = []) => {
    flushMetrics(metrics);
    flushEntries(entries);
  };
  const entry = (metric_id: number, value: string, date = today): MetricEntry => ({ id: metric_id, metric_id, date, value });

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [MetricsComponent],
      providers: [provideHttpClient(), provideHttpClientTesting(), { provide: ConfirmService, useValue: confirmFake }],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(MetricsComponent);
    el = fixture.nativeElement;
    fixture.detectChanges();
  });

  afterEach(() => http.verify());

  it('carga todas las métricas y los valores de los 7 días que terminan hoy (FR-024)', () => {
    const m = http.expectOne((r) => r.url === '/api/metrics');
    expect(m.request.params.get('all')).toBe('1');
    m.flush([metric({})]);
    const e = http.expectOne((r) => r.url === '/api/metrics/entries');
    expect(e.request.params.get('from')).toBe(addDays(today, -6));
    expect(e.request.params.get('to')).toBe(today);
    e.flush([]);
    fixture.detectChanges();
    expect(el.querySelectorAll('.history thead th').length).toBe(1 + 7);
  });

  it('en una escala, pulsar un valor lo guarda y volver a pulsarlo lo borra (US5-3)', () => {
    load([metric({})]);
    button('4').click();
    const put = http.expectOne(`/api/metrics/1/entries/${today}`);
    expect(put.request.method).toBe('PUT');
    expect(put.request.body).toEqual({ value: 4 });
    put.flush(entry(1, '4'));
    flushEntries([entry(1, '4')]);

    button('4').click();
    const del = http.expectOne(`/api/metrics/1/entries/${today}`);
    expect(del.request.method).toBe('DELETE');
    del.flush(null);
    flushEntries();
  });

  it('sí/no alterna "Sin registrar" → "Sí" → "No" (US5-5)', () => {
    load([metric({ id: 2, name: 'Ejercicio', type: 'boolean', min_value: null, max_value: null })]);
    const bool = () => el.querySelector('button.bool') as HTMLButtonElement;
    expect(bool().textContent!.trim()).toBe('Sin registrar');

    bool().click();
    let req = http.expectOne(`/api/metrics/2/entries/${today}`);
    expect(req.request.body).toEqual({ value: '1' });
    req.flush(entry(2, '1'));
    flushEntries([entry(2, '1')]);
    expect(bool().textContent!.trim()).toBe('Sí');

    bool().click();
    req = http.expectOne(`/api/metrics/2/entries/${today}`);
    expect(req.request.body).toEqual({ value: '0' });
    req.flush(entry(2, '0'));
    flushEntries([entry(2, '0')]);
    expect(bool().textContent!.trim()).toBe('No');
  });

  it('no permite avanzar más allá de hoy, pero sí retroceder (US5-9, FR-023)', () => {
    load([metric({})]);
    expect(byLabel('Día siguiente').disabled).toBeTrue();
    byLabel('Día anterior').click();
    const req = http.expectOne((r) => r.url === '/api/metrics/entries');
    expect(req.request.params.get('to')).toBe(addDays(today, -1));
    req.flush([]);
    fixture.detectChanges();
    expect(byLabel('Día siguiente').disabled).toBeFalse();
  });

  it('archivar envía archived: 1 y recarga (US5-7)', () => {
    load([metric({})]);
    button('Archivar').click();
    const req = http.expectOne('/api/metrics/1');
    expect(req.request.method).toBe('PUT');
    expect(req.request.body).toEqual({ archived: 1 });
    req.flush(metric({ archived: 1 }));
    load([metric({ archived: 1 })]);
    expect(el.querySelector('.entries .empty')).not.toBeNull();
  });

  it('"Eliminar" solo aparece en las archivadas y respeta la confirmación (US5-8)', async () => {
    load([metric({}), metric({ id: 9, name: 'Vieja', archived: 1 })]);
    expect(buttons('Eliminar').length).toBe(0);
    button('1 archivada').click();
    fixture.detectChanges();

    confirmFake.ask.and.resolveTo(false);
    button('Eliminar').click();
    await fixture.whenStable();
    http.expectNone('/api/metrics/9');

    confirmFake.ask.and.resolveTo(true);
    button('Eliminar').click();
    await fixture.whenStable();
    expect(confirmFake.ask.calls.mostRecent().args[0].title).toBe('¿Borrar la métrica «Vieja»?');
    const req = http.expectOne('/api/metrics/9');
    expect(req.request.method).toBe('DELETE');
    req.flush(null);
    load([metric({})]);
  });

  it('bajar la primera métrica manda un solo pedido de orden con las activas (US5-6, FR-020, DEU-13)', () => {
    load([metric({ id: 1, sort_order: 0 }), metric({ id: 2, name: 'Energía', sort_order: 1 })]);
    (el.querySelectorAll('button[aria-label="Bajar"]')[0] as HTMLButtonElement).click();
    const r = http.expectOne('/api/metrics/order');
    expect(r.request.method).toBe('PUT');
    expect(r.request.body).toEqual({ ids: [2, 1] });
    r.flush([]);
    load([metric({ id: 2, name: 'Energía', sort_order: 0 }), metric({ id: 1, sort_order: 1 })]);
  });

  it('una escala de más de 11 valores no se envía y avisa en el campo Máximo (DEU-12)', async () => {
    load([]);
    button('Nueva métrica').click();
    fixture.detectChanges();
    await fixture.whenStable();
    const comp = fixture.componentInstance;
    comp.patch('name', 'Ánimo');
    comp.patch('min_value', 1);
    comp.patch('max_value', 20);
    fixture.detectChanges();
    await fixture.whenStable();
    button('Crear métrica').click();
    fixture.detectChanges();
    const max = el.querySelector('input[name="maxValue"]') as HTMLInputElement;
    expect(max.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(max);
    expect(el.querySelector('.field-error')!.textContent).toContain('hasta 11 valores');
    http.expectNone((r) => r.method === 'POST');
    // 0 a 10 son 11 valores: se envía
    comp.patch('min_value', 0);
    comp.patch('max_value', 10);
    fixture.detectChanges();
    await fixture.whenStable();
    button('Crear métrica').click();
    http.expectOne((r) => r.method === 'POST' && r.url === '/api/metrics');
  });

  it('una escala guardada de 0 a 20 se renombra sin tope: envía el PUT (DEU-12)', async () => {
    const vieja = metric({ id: 7, name: 'Heredada', min_value: 0, max_value: 20 });
    load([vieja]);
    const comp = fixture.componentInstance;
    comp.editMetric(vieja);
    comp.patch('name', 'Heredada 2');
    fixture.detectChanges();
    await fixture.whenStable();
    button('Guardar cambios').click();
    fixture.detectChanges();
    const r = http.expectOne((x) => x.method === 'PUT' && x.url === '/api/metrics/7');
    expect(r.request.body.name).toBe('Heredada 2');
    expect(el.querySelector('.field-error')).toBeNull();
    r.flush(metric({ ...vieja, name: 'Heredada 2' }));
    http.expectOne((x) => x.url === '/api/metrics' && x.method === 'GET').flush([]);
    http.expectOne((x) => x.url === '/api/metrics/entries').flush([]);
  });

  it('cambiar el rango de una escala guardada a otro de más de 11 valores avisa y no envía (DEU-12)', async () => {
    const vieja = metric({ id: 7, name: 'Heredada', min_value: 0, max_value: 20 });
    load([vieja]);
    const comp = fixture.componentInstance;
    comp.editMetric(vieja);
    comp.patch('max_value', 30);
    fixture.detectChanges();
    await fixture.whenStable();
    button('Guardar cambios').click();
    fixture.detectChanges();
    expect(el.querySelector('.field-error')!.textContent).toContain('hasta 11 valores');
    http.expectNone((x) => x.method === 'PUT');
  });

  it('si el pedido de orden falla, muestra el error y no recarga (DEU-13)', () => {
    load([metric({ id: 1, sort_order: 0 }), metric({ id: 2, name: 'Energía', sort_order: 1 })]);
    (el.querySelectorAll('button[aria-label="Bajar"]')[0] as HTMLButtonElement).click();
    http.expectOne('/api/metrics/order').flush({ error: 'Métrica no encontrada' }, { status: 404, statusText: 'Not Found' });
    fixture.detectChanges();
    expect(fixture.componentInstance.error()).toBe('Métrica no encontrada');
    expect(fixture.componentInstance.busy()).toBeFalse();
  });

  it('"Crear métrica" sin nombre no envía y marca el campo; con nombre sí (US5-2, FR-021)', async () => {
    load([]);
    button('Nueva métrica').click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(button('Crear métrica').disabled).toBeFalse();
    button('Crear métrica').click();
    fixture.detectChanges();
    const name = el.querySelector('input[name="metricName"]') as HTMLInputElement;
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(name);
    http.expectNone((r) => r.method === 'POST');
    fixture.componentInstance.patch('name', '   '); // solo espacios: también se avisa
    fixture.detectChanges();
    await fixture.whenStable();
    button('Crear métrica').click();
    fixture.detectChanges();
    expect(el.querySelector('.field-error')!.textContent).toContain('Escribe un nombre');
    http.expectNone((r) => r.method === 'POST');
  });
});

describe('catIndex (colores guardados → --cat-n)', () => {
  const palette = ['#a9b5f5', '#f3b76b', '#7fd3a8', '#ea7a70', '#d69ae8', '#6fc8de', '#c9c07a', '#a08f7a'];
  it('los colores de la paleta usan su categoría', () => {
    palette.forEach((c, i) => expect(catIndex(c, palette)).toBe(i + 1));
    expect(catIndex('#A9B5F5', palette)).toBe(1);
  });
  it('las tres métricas iniciales heredadas quedan en categorías distintas', () => {
    expect(catIndex('#5b6ee1', palette)).toBe(1);
    expect(catIndex('#e8a33d', palette)).toBe(2);
    expect(catIndex('#8a5a3c', palette)).toBe(8);
  });
  it('cualquier otro hex va a la categoría de matiz más cercano, no siempre a la 1', () => {
    expect(catIndex('#ff0000', palette)).toBe(4);
    expect(catIndex('#00ff00', palette)).toBe(3);
    expect(catIndex('#00bcd4', palette)).toBe(6);
    expect(catIndex('#808080', palette)).toBe(8);
    expect(catIndex('no es un color', palette)).toBe(8);
  });
});
