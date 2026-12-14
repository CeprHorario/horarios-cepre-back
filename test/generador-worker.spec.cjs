// Requiere los artefactos de npm run build (o Nest en modo watch).
// node --test test/generador-worker.spec.cjs — sin BD ni servicios externos.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ejecutarAGEnWorker } = require('../dist/modules/generador/ag.runner');
const { generarAG } = require('../dist/modules/generador/ag.engine');
const {
  GeneradorService,
} = require('../dist/modules/generador/generador.service');
const options = {
  semilla: 'worker-test',
  poblacion: 4,
  generacionesEtapa1: 3,
  generacionesEtapa2: 3,
  dias: ['Lunes'],
  respetarAsignaciones: false,
};
function fixture() {
  return {
    proceso: {
      id: 1,
      schema: 'sintetico',
      nombre: 'Prueba',
      anio: 2027,
      inicio: '2027-01-01',
      fin: '2027-04-01',
      minutosPorBloque: 40,
      minutosDescanso: 5,
    },
    cursos: [{ id: 1, nombre: 'Curso' }],
    areas: [
      {
        id: 1,
        nombre: 'Área',
        horasPorCurso: [{ cursoId: 1, bloquesSemanales: 2 }],
      },
    ],
    turnos: [
      {
        id: 1,
        nombre: 'T1',
        inicioMinuto: 480,
        finMinuto: 565,
        bloques: [
          { id: 1, periodo: 1, startMinute: 480, endMinute: 520, minutos: 40 },
          { id: 2, periodo: 2, startMinute: 525, endMinute: 565, minutos: 40 },
        ],
      },
    ],
    salones: [
      {
        id: 'a',
        nombre: 'A',
        sedeId: 1,
        areaId: 1,
        turnoId: 1,
        capacidad: 100,
      },
    ],
    docentes: [
      {
        id: 'teacher',
        nombre: 'Docente',
        cursoId: 1,
        maxBloques: 2,
        jobStatus: 'PartTime',
        isCoordinator: false,
        puntaje_evaluacion: null,
        bloquesAsignados: 0,
        disponibilidad: [
          { weekday: 'Lunes', startMinute: 480, endMinute: 565 },
        ],
      },
    ],
    horarios: [],
  };
}
test('worker real devuelve la misma propuesta que el motor con igual semilla', async () => {
  const input = fixture(),
    before = structuredClone(input);
  const result = await ejecutarAGEnWorker(input, options);
  assert.deepEqual(result, generarAG(input, options));
  assert.deepEqual(input, before);
  assert.equal(result.factible, true);
});
test('el event loop sigue atendiendo mientras el worker genera', async () => {
  let ticks = 0;
  const timer = setInterval(() => ticks++, 1);
  try {
    await ejecutarAGEnWorker(fixture(), options);
    assert.ok(ticks > 0);
  } finally {
    clearInterval(timer);
  }
});
test('timeout termina el worker y permite otra ejecución', async () => {
  await assert.rejects(
    ejecutarAGEnWorker(fixture(), options, { timeoutMs: 1 }),
    /tiempo máximo/,
  );
  assert.equal((await ejecutarAGEnWorker(fixture(), options)).factible, true);
});
test('cancelación antes y durante la ejecución', async () => {
  const early = new AbortController();
  early.abort();
  await assert.rejects(
    ejecutarAGEnWorker(fixture(), options, { signal: early.signal }),
    /cancelada/,
  );
  const running = new AbortController();
  const task = ejecutarAGEnWorker(fixture(), options, {
    signal: running.signal,
  });
  const check = assert.rejects(task, /cancelada/);
  running.abort();
  await check;
});
test('propaga errores del algoritmo y valida el límite de tiempo', async () => {
  await assert.rejects(
    ejecutarAGEnWorker(fixture(), { ...options, poblacion: 1 }),
    /poblacion/,
  );
  await assert.rejects(
    ejecutarAGEnWorker(fixture(), options, { timeoutMs: Infinity }),
    /timeoutMs/,
  );
});
test('servicio carga una instancia y devuelve propuesta sin métodos de escritura', async () => {
  let reads = 0;
  const service = new GeneradorService({
    cargar: async () => {
      reads++;
      return fixture();
    },
  });
  const result = await service.generar(options);
  assert.equal(reads, 1);
  assert.equal(result.horarios.length, 2);
});
test('servicio bloquea trabajos concurrentes y cancela al cerrar el módulo', async () => {
  let release;
  const service = new GeneradorService({
    cargar: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  const task = service.generar(options);
  const rejected = assert.rejects(task, /cancelada/);
  await assert.rejects(service.generar(options), /Ya hay una generación/);
  service.onModuleDestroy();
  release(fixture());
  await rejected;
});
test('un fallo de lectura no deja el servicio ocupado', async () => {
  let fail = true;
  const service = new GeneradorService({
    cargar: async () => {
      if (fail) throw Error('lectura fallida');
      return fixture();
    },
  });
  await assert.rejects(service.generar(options), /lectura fallida/);
  fail = false;
  assert.equal((await service.generar(options)).factible, true);
});
