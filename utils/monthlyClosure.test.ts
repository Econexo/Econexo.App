import { describe, it, expect } from 'vitest';
import {
  buildClosureCompanies,
  groupByDestination,
  defaultAssignment,
  staleDestinationIds,
  snapshotFingerprint,
  closureTotalKg,
  closureToSheet,
  outsideClosureKg,
  reconcileClosure,
  UNKNOWN_COMPANY_NAME,
  type ClosureDoc,
  type CompanyInfo,
  type StoredClosure,
} from './monthlyClosure';
import { localDayToISO } from './dateRange';
import { cellValue } from './xlsx';

const retiro = (
  fecha: string,
  owner: string,
  items: { waste_type: string; quantity: unknown; destination?: string }[],
  extra: Record<string, unknown> = {},
): ClosureDoc => ({
  user_id: owner,
  created_at: localDayToISO(fecha),
  metadata: { waste_details: items, ...extra },
});

const directory: Record<string, CompanyInfo> = {
  empA: { name: 'Alfa SpA', rut: '76.111.111-1', isManual: false },
  empB: { name: 'Beta Ltda', rut: '76.222.222-2', isManual: false },
  manual1: { name: 'Minimarket Gamma', rut: '12.345.678-9', isManual: true },
};

const stored = (over: Partial<StoredClosure>): StoredClosure => ({
  id: 'x', period: '2026-08', destination_id: 'gcr', destination_name: 'GCR',
  companies: [], total_kg: 0, fingerprint: '', closed_by: null,
  closed_at: '2026-09-01T12:00:00.000Z', ...over,
});

describe('buildClosureCompanies', () => {
  it('atribuye el retiro de un cliente manual al cliente, no al operario', () => {
    const docs = [retiro('2026-09-10', 'operario', [{ waste_type: 'Cartón', quantity: 10 }],
      { unregistered_client_id: 'manual1' })];
    const [c] = buildClosureCompanies(docs, directory, '2026-09');
    expect(c.companyId).toBe('manual1');
    expect(c.name).toBe('Minimarket Gamma');
    expect(c.isManual).toBe(true);
  });

  it('usa «Empresa sin ficha» si la empresa no está en el directorio', () => {
    const docs = [retiro('2026-09-10', 'operario', [{ waste_type: 'Cartón', quantity: 5 }],
      { unregistered_client_id: 'borrado' })];
    const [c] = buildClosureCompanies(docs, directory, '2026-09');
    expect(c.name).toBe(UNKNOWN_COMPANY_NAME);
    expect(c.isManual).toBe(true);
  });

  it('agrupa por material y trunca cada ítem antes de sumar, como en los CT', () => {
    const docs = [
      retiro('2026-09-02', 'empA', [{ waste_type: 'Vidrio', quantity: 1.19 }]),
      retiro('2026-09-03', 'empA', [{ waste_type: 'Vidrio', quantity: 1.19 }]),
    ];
    const [c] = buildClosureCompanies(docs, directory, '2026-09');
    expect(c.materials).toEqual([{ material: 'Vidrio', kg: 2.2 }]);
    expect(c.totalKg).toBe(2.2);
  });

  it('lee cantidades escritas con coma decimal', () => {
    const docs = [retiro('2026-09-02', 'empA', [{ waste_type: 'Vidrio', quantity: '9,4' }])];
    const [c] = buildClosureCompanies(docs, directory, '2026-09');
    expect(c.totalKg).toBe(9.4);
  });

  it('incluye el último día del mes y excluye el primero del siguiente', () => {
    const docs = [
      retiro('2026-09-30', 'empA', [{ waste_type: 'Vidrio', quantity: 3 }]),
      retiro('2026-10-01', 'empA', [{ waste_type: 'Vidrio', quantity: 7 }]),
    ];
    const [c] = buildClosureCompanies(docs, directory, '2026-09');
    expect(c.totalKg).toBe(3);
  });

  it('omite documentos sin residuos y no crea empresas vacías', () => {
    const docs = [retiro('2026-09-10', 'empB', [])];
    expect(buildClosureCompanies(docs, directory, '2026-09')).toEqual([]);
  });

  it('junta los N° de CT sin repetir, como CT y en orden', () => {
    const docs = [
      retiro('2026-09-10', 'empA', [{ waste_type: 'Vidrio', quantity: 1 }], { cert_number: 'CR N°:010' }),
      retiro('2026-09-05', 'empA', [{ waste_type: 'Vidrio', quantity: 1 }], { cert_number: 'CT N°:002' }),
    ];
    const [c] = buildClosureCompanies(docs, directory, '2026-09');
    expect(c.certNumbers).toEqual(['CT N°:002', 'CT N°:010']);
  });

  it('ordena las empresas por nombre', () => {
    const docs = [
      retiro('2026-09-10', 'empB', [{ waste_type: 'Vidrio', quantity: 1 }]),
      retiro('2026-09-10', 'empA', [{ waste_type: 'Vidrio', quantity: 1 }]),
    ];
    expect(buildClosureCompanies(docs, directory, '2026-09').map(c => c.name))
      .toEqual(['Alfa SpA', 'Beta Ltda']);
  });
});

describe('groupByDestination', () => {
  it('deja fuera las empresas en «No incluir»', () => {
    const docs = [
      retiro('2026-09-10', 'empA', [{ waste_type: 'Vidrio', quantity: 1 }]),
      retiro('2026-09-10', 'empB', [{ waste_type: 'Vidrio', quantity: 2 }]),
    ];
    const companies = buildClosureCompanies(docs, directory, '2026-09');
    const groups = groupByDestination(companies, { empA: 'gcr', empB: null });
    expect([...groups.keys()]).toEqual(['gcr']);
    expect(groups.get('gcr')!.map(c => c.companyId)).toEqual(['empA']);
  });
});

describe('defaultAssignment', () => {
  const companies = buildClosureCompanies([
    retiro('2026-09-10', 'empA', [{ waste_type: 'Vidrio', quantity: 1 }]),
    retiro('2026-09-10', 'empB', [{ waste_type: 'Vidrio', quantity: 1 }]),
  ], directory, '2026-09');
  const withA = (dest: string, period: string) => stored({
    destination_id: dest, period, companies: [companies[0]],
  });

  it('toma el gestor del cierre más reciente en que aparece la empresa', () => {
    const closures = [withA('sorepa', '2026-07'), withA('gcr', '2026-08')];
    expect(defaultAssignment(companies, closures, ['gcr', 'sorepa'], '2026-09'))
      .toEqual({ empA: 'gcr', empB: null });
  });

  it('ignora cierres de meses posteriores al que se está cerrando', () => {
    const closures = [withA('gcr', '2026-08'), withA('sorepa', '2026-10')];
    expect(defaultAssignment(companies, closures, ['gcr', 'sorepa'], '2026-09').empA).toBe('gcr');
  });

  it('si el mes ya está cerrado, usa solo ese cierre: lo excluido sigue excluido', () => {
    const closures = [
      withA('gcr', '2026-08'),
      stored({ destination_id: 'gcr', period: '2026-09', companies: [companies[1]] }),
    ];
    expect(defaultAssignment(companies, closures, ['gcr'], '2026-09'))
      .toEqual({ empA: null, empB: 'gcr' });
  });

  it('deja en «No incluir» si el gestor anterior está desactivado', () => {
    const closures = [withA('viejo', '2026-08')];
    expect(defaultAssignment(companies, closures, ['gcr'], '2026-09').empA).toBeNull();
  });
});

describe('staleDestinationIds', () => {
  it('devuelve los gestores del período que ya no tienen empresas', () => {
    const closures = [
      stored({ period: '2026-09', destination_id: 'gcr' }),
      stored({ period: '2026-09', destination_id: 'sorepa' }),
      stored({ period: '2026-08', destination_id: 'otro' }),
    ];
    expect(staleDestinationIds(closures, '2026-09', ['gcr'])).toEqual(['sorepa']);
  });
});

describe('snapshotFingerprint', () => {
  const docs = [
    retiro('2026-09-10', 'empA', [{ waste_type: 'Vidrio', quantity: 1 }], { cert_number: 'CT N°:001' }),
    retiro('2026-09-11', 'empB', [{ waste_type: 'Vidrio', quantity: 2 }], { cert_number: 'CT N°:002' }),
  ];

  it('no cambia si solo cambia el orden de los documentos', () => {
    const a = snapshotFingerprint(buildClosureCompanies(docs, directory, '2026-09'));
    const b = snapshotFingerprint(buildClosureCompanies([...docs].reverse(), directory, '2026-09'));
    expect(a).toBe(b);
  });

  it('cambia si cambia un kilo o aparece un CT', () => {
    const base = snapshotFingerprint(buildClosureCompanies(docs, directory, '2026-09'));
    const otroKg = [docs[0], retiro('2026-09-11', 'empB', [{ waste_type: 'Vidrio', quantity: 3 }], { cert_number: 'CT N°:002' })];
    const otroCt = [...docs, retiro('2026-09-12', 'empB', [{ waste_type: 'Vidrio', quantity: 0.5 }], { cert_number: 'CT N°:003' })];
    expect(snapshotFingerprint(buildClosureCompanies(otroKg, directory, '2026-09'))).not.toBe(base);
    expect(snapshotFingerprint(buildClosureCompanies(otroCt, directory, '2026-09'))).not.toBe(base);
  });
});

describe('closureTotalKg y closureToSheet', () => {
  const companies = buildClosureCompanies([
    retiro('2026-09-10', 'empA', [{ waste_type: 'Vidrio', quantity: 1.25 }, { waste_type: 'Cartón', quantity: 2 }], { cert_number: 'CT N°:001' }),
    retiro('2026-09-10', 'empB', [{ waste_type: 'Vidrio', quantity: 4 }], { cert_number: 'CT N°:002' }),
  ], { ...directory, empB: { name: 'Beta\tLtda\nSur', rut: '1-9', isManual: false } }, '2026-09');

  it('suma los totales ya truncados', () => {
    expect(closureTotalKg(companies)).toBe(7.2);
  });

  const sheet = closureToSheet('GCR', '2026-09', companies);
  const values = sheet.rows.map(r => r.map(cellValue));

  it('arma una fila por residuo, subtotal por empresa y total general, con kilos 1.0 con punto', () => {
    expect(values[0]).toEqual(['Cierre mensual de residuos valorizados — Septiembre 2026']);
    expect(values[1][0]).toBe('Gestor: GCR  ·  2 empresa(s)  ·  7.2 kg');
    expect(values[3]).toEqual(['Empresa', 'RUT', 'Residuo', 'Kg', 'N° CT']);
    expect(values).toContainEqual(['Alfa SpA', '76.111.111-1', 'Cartón', '2.0', 'CT N°:001']);
    expect(values).toContainEqual(['', '', 'Vidrio', '1.2', '']);
    expect(values).toContainEqual(['', '', 'Subtotal', '3.2', '']);
    expect(values.find(r => r[0] === 'TOTAL')?.[3]).toBe('7.2');
  });

  it('muestra cada empresa una sola vez, en una celda combinada sobre su bloque', () => {
    expect(values.filter(r => r[0] === 'Alfa SpA')).toHaveLength(1);
    // Alfa: filas 5-7 (dos residuos + subtotal).
    expect(sheet.merges).toEqual(expect.arrayContaining(['A5:A7', 'B5:B7', 'E5:E7']));
  });

  it('no usa separador de miles: 1234.5, no 1.234,5', () => {
    const grande = buildClosureCompanies([
      retiro('2026-09-10', 'empA', [{ waste_type: 'Cartón', quantity: 1234.56 }]),
    ], directory, '2026-09');
    const filas = closureToSheet('GCR', '2026-09', grande).rows.map(r => r.map(cellValue));
    expect(filas.find(r => r[0] === 'TOTAL')?.[3]).toBe('1234.5');
  });

  it('limpia tabulaciones y saltos de línea en los textos', () => {
    expect(values).toContainEqual(['Beta Ltda Sur', '1-9', 'Vidrio', '4.0', 'CT N°:002']);
  });
});

describe('solo lo valorizado va al gestor', () => {
  const docs = [
    retiro('2026-09-05', 'empA', [
      { waste_type: 'Madera', quantity: 460, destination: 'rescon' },
      { waste_type: 'Cartón', quantity: 5.3 },
    ], { cert_number: 'CT N°:134' }),
    retiro('2026-09-06', 'empA', [{ waste_type: 'Madera', quantity: 100, destination: 'rescon' }], { cert_number: 'CT N°:138' }),
    retiro('2026-09-07', 'empB', [{ waste_type: 'Domiciliarios', quantity: 50 }], { cert_number: 'CT N°:139' }),
  ];
  const companies = buildClosureCompanies(docs, directory, '2026-09');

  it('deja la madera a RESCON fuera de los kilos y del total', () => {
    const alfa = companies.find(c => c.companyId === 'empA')!;
    expect(alfa.materials).toEqual([{ material: 'Cartón', kg: 5.3 }]);
    expect(alfa.totalKg).toBe(5.3);
    expect(alfa.outside).toEqual([{ material: 'Madera', destination: 'rescon', kg: 560 }]);
  });

  it('no lista CT que no llevan nada valorizado', () => {
    expect(companies.find(c => c.companyId === 'empA')!.certNumbers).toEqual(['CT N°:134']);
  });

  it('omite empresas sin nada valorizado en el mes', () => {
    expect(companies.map(c => c.companyId)).toEqual(['empA']);
  });

  it('suma aparte lo que queda fuera, por destino', () => {
    expect(outsideClosureKg(docs, '2026-09')).toEqual({ rescon: 560, relleno_sanitario: 50 });
  });
});

describe('gestor indicado en el CT', () => {
  const docs = [
    retiro('2026-09-10', 'empA', [
      { waste_type: 'Cartón', quantity: 10, gestor_id: 'sorepa' } as any,
      { waste_type: 'Plástico PET', quantity: 4 },
      { waste_type: 'Escombros', quantity: 7, destination: 'rescon' },
    ], { cert_number: 'CT N°:001' }),
  ];

  it('separa los residuos con gestor en su propia fila', () => {
    const companies = buildClosureCompanies(docs, directory, '2026-09');
    expect(companies.map(c => [c.fixedDestinationId ?? null, c.totalKg])).toEqual([[null, 4], ['sorepa', 10]]);
    // Lo que no va al gestor se muestra una sola vez.
    expect(companies.filter(c => c.outside).length).toBe(1);
  });

  it('manda el cartón a SOREPA aunque la empresa esté asignada a GCR', () => {
    const companies = buildClosureCompanies(docs, directory, '2026-09');
    const groups = groupByDestination(companies, { empA: 'gcr' });
    expect(groups.get('sorepa')!.map(c => c.materials)).toEqual([[{ material: 'Cartón', kg: 10 }]]);
    expect(groups.get('gcr')!.map(c => c.totalKg)).toEqual([4]);
    // El mismo CT respalda los dos envíos.
    expect(groups.get('sorepa')![0].certNumbers).toEqual(['CT N°:001']);
  });

  it('con «No incluir», el residuo con gestor fijo igual va a su gestor', () => {
    const groups = groupByDestination(buildClosureCompanies(docs, directory, '2026-09'), { empA: null });
    expect([...groups.keys()]).toEqual(['sorepa']);
  });

  it('si el gestor está desactivado, vuelve a la asignación por empresa', () => {
    const companies = buildClosureCompanies(docs, directory, '2026-09', ['gcr']);
    expect(companies).toHaveLength(1);
    expect(companies[0].totalKg).toBe(14);
  });

  it('la asignación sugerida ignora las filas con gestor fijo', () => {
    const companies = buildClosureCompanies(docs, directory, '2026-09');
    expect(defaultAssignment(companies, [], ['gcr', 'sorepa'], '2026-09')).toEqual({ empA: null });
  });

  it('la huella cambia si un residuo cambia de gestor', () => {
    const otro = [retiro('2026-09-10', 'empA', [
      { waste_type: 'Cartón', quantity: 10, gestor_id: 'gcr' } as any,
      { waste_type: 'Plástico PET', quantity: 4 },
    ], { cert_number: 'CT N°:001' })];
    expect(snapshotFingerprint(buildClosureCompanies(otro, directory, '2026-09')))
      .not.toBe(snapshotFingerprint(buildClosureCompanies(docs, directory, '2026-09')));
  });
});

describe('gestor del CT igual al asignado', () => {
  it('la empresa aparece una sola vez en ese gestor, con los kilos sumados', () => {
    const docs = [
      retiro('2026-09-10', 'empA', [{ waste_type: 'Cartón', quantity: 10, gestor_id: 'gcr' } as any], { cert_number: 'CT N°:001' }),
      retiro('2026-09-12', 'empA', [{ waste_type: 'Cartón', quantity: 5 }], { cert_number: 'CT N°:002' }),
    ];
    const groups = groupByDestination(buildClosureCompanies(docs, directory, '2026-09'), { empA: 'gcr' });
    const gcr = groups.get('gcr')!;
    expect(gcr).toHaveLength(1);
    expect(gcr[0].materials).toEqual([{ material: 'Cartón', kg: 15 }]);
    expect(gcr[0].certNumbers).toEqual(['CT N°:001', 'CT N°:002']);
  });
});

describe('empresa que aparece después de cerrar el mes', () => {
  const soloB = buildClosureCompanies([
    retiro('2026-09-10', 'empB', [{ waste_type: 'Vidrio', quantity: 1 }]),
  ], directory, '2026-09');
  const ambas = buildClosureCompanies([
    retiro('2026-09-10', 'empA', [{ waste_type: 'Plástico HDPE', quantity: 30 }]),
    retiro('2026-09-10', 'empB', [{ waste_type: 'Vidrio', quantity: 1 }]),
  ], directory, '2026-09');
  const agosto = stored({ period: '2026-08', destination_id: 'gcr', companies: [ambas[0]] });

  it('no queda en «No incluir»: toma el gestor de meses anteriores', () => {
    // Se cerró septiembre cuando solo existía empB; después se emitió el CT de empA.
    const septiembre = stored({
      period: '2026-09', destination_id: 'gcr', companies: soloB,
      fingerprint: snapshotFingerprint(soloB),
    });
    expect(defaultAssignment(ambas, [agosto, septiembre], ['gcr'], '2026-09'))
      .toEqual({ empA: 'gcr', empB: 'gcr' });
  });

  it('si existía al cerrar y se dejó fuera, sigue fuera', () => {
    const septiembre = stored({
      period: '2026-09', destination_id: 'gcr', companies: [ambas[1]],
      fingerprint: snapshotFingerprint(ambas),
    });
    expect(defaultAssignment(ambas, [agosto, septiembre], ['gcr'], '2026-09').empA).toBeNull();
  });
});

describe('reconcileClosure', () => {
  const docs = [
    retiro('2026-10-05', 'empA', [{ waste_type: 'Plástico HDPE', quantity: 40.27 }, { waste_type: 'Cartón', quantity: 10 }]),
    retiro('2026-10-06', 'empB', [{ waste_type: 'Plástico HDPE', quantity: 25 }]),
    retiro('2026-10-07', 'empB', [{ waste_type: 'Plástico HDPE', quantity: 5, destination: 'relleno_sanitario' }]),
  ];
  const companies = buildClosureCompanies(docs, directory, '2026-10');
  const recon = reconcileClosure(docs, companies, { empA: 'gcr', empB: null }, '2026-10');
  const hdpe = recon.rows.find(r => r.material === 'Plástico HDPE')!;

  it('explica cada kilo del Panel: enviado, sin incluir, fuera de valorización', () => {
    expect(hdpe.panelKg).toBe(70.27);
    expect(hdpe.sentKg).toBe(40.2);
    expect(hdpe.excludedKg).toBe(25);
    expect(hdpe.outsideKg).toBe(5);
    // Solo queda el truncado del decimal.
    expect(hdpe.roundingKg).toBe(0.07);
  });

  it('lista las empresas en «No incluir» con sus kilos', () => {
    expect(recon.excludedCompanies).toEqual([{ name: 'Beta Ltda', kg: 25 }]);
  });

  it('una empresa que solo tiene relleno igual cuenta en el cuadre', () => {
    const soloRelleno = [retiro('2026-10-08', 'empB', [{ waste_type: 'Plástico HDPE', quantity: 3, destination: 'relleno_sanitario' }])];
    const r = reconcileClosure(soloRelleno, buildClosureCompanies(soloRelleno, directory, '2026-10'), {}, '2026-10');
    expect(r.rows).toEqual([expect.objectContaining({ material: 'Plástico HDPE', panelKg: 3, outsideKg: 3, roundingKg: 0 })]);
  });
});

describe('retiros comunitarios (CRC)', () => {
  const docs = [
    retiro('2026-10-10', 'admin1', [{ waste_type: 'Plástico HDPE', quantity: 176 }],
      { cert_number: 'CRC N°:004', community_name: 'Corporación Municipal' }),
    retiro('2026-10-12', 'admin1', [{ waste_type: 'Vidrio', quantity: 30 }],
      { cert_number: 'CRC N°:005', community_name: 'Junta Vecinal 12' }),
    retiro('2026-10-12', 'admin1', [{ waste_type: 'Cartón', quantity: 5 }], { cert_number: 'CT N°:050' }),
  ];
  const dir = { ...directory, admin1: { name: 'EcoNexo SpA', rut: '1-9', isManual: false } };

  it('cada comunidad sale con su nombre, no sumada a la ficha del admin', () => {
    const companies = buildClosureCompanies(docs, dir, '2026-10');
    expect(companies.map(c => [c.name, c.totalKg])).toEqual([
      ['Corporación Municipal', 176],
      ['EcoNexo SpA', 5],
      ['Junta Vecinal 12', 30],
    ]);
    expect(companies.find(c => c.name === 'Corporación Municipal')!.certNumbers).toEqual(['CRC N°:004']);
  });

  it('se puede asignar a un gestor como cualquier empresa', () => {
    const companies = buildClosureCompanies(docs, dir, '2026-10');
    const corp = companies.find(c => c.name === 'Corporación Municipal')!;
    const groups = groupByDestination(companies, { [corp.companyId]: 'gcr' });
    expect(groups.get('gcr')!.map(c => c.name)).toEqual(['Corporación Municipal']);
  });
});
