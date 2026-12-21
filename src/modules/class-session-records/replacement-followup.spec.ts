import {
  describeBlocks,
  lima,
  limaDate,
  replacementTeacherDedupe,
  replacementTeacherNotice,
} from './replacement-followup';

const block = (period: number, start: string, end: string) => ({
  period,
  snapshot: { className: 'B-101', course: 'Matemática' },
  scheduledStart: new Date(start),
  scheduledEnd: new Date(end),
  date: new Date('2026-12-21T00:00:00.000Z'),
});

describe('limaDate', () => {
  it('formatea fechas puras sin desplazar el día', () => {
    expect(limaDate('2026-12-21')).toBe('21/12/2026');
    expect(limaDate('2026-12-21T00:00:00.000Z')).toBe('21/12/2026');
    expect(limaDate(new Date('2026-12-21T00:00:00.000Z'))).toBe('21/12/2026');
  });

  it('convierte instantes a la fecha de Lima', () => {
    // 21/12 21:10 en Lima = 22/12 02:10 UTC
    expect(limaDate(new Date('2026-12-22T02:10:00.000Z'))).toBe('21/12/2026');
    expect(limaDate('2026-12-21T15:45:00.000Z')).toBe('21/12/2026');
    expect(limaDate(new Date('2027-01-01T04:59:00.000Z'))).toBe('31/12/2026');
  });

  it('devuelve vacío para valores inválidos', () => {
    expect(limaDate('no-es-fecha')).toBe('');
  });
});

describe('lima', () => {
  it('muestra HH:MM en hora de Lima', () => {
    expect(lima(new Date('2026-12-21T15:45:00.000Z'))).toBe('10:45');
  });
});

describe('describeBlocks', () => {
  it('ordena los bloques, usa horas de Lima y fecha dd/mm/aaaa', () => {
    expect(
      describeBlocks([
        block(4, '2026-12-21T15:15:00Z', '2026-12-21T15:55:00Z'),
        block(3, '2026-12-21T14:30:00Z', '2026-12-21T15:10:00Z'),
      ]),
    ).toBe('B-101 · Matemática · 3º y 4º bloque (09:30–10:55) · 21/12/2026');
  });
});

describe('Aviso al reemplazante (H02)', () => {
  const records = [block(2, '2026-12-21T13:45:00Z', '2026-12-21T14:25:00Z')];

  it('cada evento tiene su título y remite a «Mis clases por reemplazo»', () => {
    const titles = (
      [
        'PROPOSED',
        'ASSIGNED',
        'ASSIGNED_EMERGENCY',
        'AUTHORIZED',
        'REJECTED',
        'REVOKED',
      ] as const
    ).map((event) => replacementTeacherNotice(records, event));
    expect(titles.map((n) => n.title)).toEqual([
      'Te propusieron como reemplazante (pendiente de aprobación)',
      'Te asignaron un reemplazo',
      'Te asignaron un reemplazo de emergencia',
      'Reemplazo aprobado',
      'Reemplazo rechazado',
      'Reemplazo revocado',
    ]);
    for (const notice of titles) {
      expect(notice.message).toContain(
        'B-101 · Matemática · 2º bloque (08:45–09:25) · 21/12/2026',
      );
      expect(notice.message).toContain('Revisa “Mis clases por reemplazo”');
    }
  });

  it('deduplica la creación por operación y la resolución por cobertura', () => {
    const coverage = { id: 7, operationId: 'op-1' };
    expect(replacementTeacherDedupe(coverage, 'ASSIGNED_EMERGENCY')).toBe(
      'replacement-teacher:op-1:ASSIGNED_EMERGENCY',
    );
    expect(replacementTeacherDedupe(coverage, 'PROPOSED')).toBe(
      'replacement-teacher:op-1:PROPOSED',
    );
    expect(replacementTeacherDedupe(coverage, 'REVOKED')).toBe(
      'replacement-teacher:coverage:7:REVOKED',
    );
    expect(
      replacementTeacherDedupe({ id: 7, operationId: null }, 'ASSIGNED'),
    ).toBe('replacement-teacher:coverage:7:ASSIGNED');
  });
});
