// Cierre mensual: qué kilos y residuos de cada empresa se envían a cada gestor.
// Lógica pura y sin Supabase para poder testearla. Ver
// docs/superpowers/specs/2026-09-30-cierre-mensual-design.md.

import { monthRange, isWithin } from './dateRange';
import { wasteItemsOf, parseQuantity, destinationOf, type WasteDestination } from './wasteClassification';
import { normalizeMaterialType } from './materialCalculations';
import { sumTruncated, truncateTo } from './formatKg';
import type { XlsxCell, XlsxSheet, XlsxStyle } from './xlsx';
import { toTransportLabel } from './documentTypes';
import { periodLabel } from './monthlyBreakdown';

/** Un retiro tal como lo carga el Panel mensual. */
export interface ClosureDoc {
  user_id: string;
  created_at: string;
  metadata?: {
    waste_details?: unknown;
    cert_number?: string;
    unregistered_client_id?: string;
    /** Retiro comunitario (CRC): nombre de la comunidad o institución. */
    community_name?: string;
  } | null;
}

export interface CompanyInfo {
  name: string;
  rut: string;
  isManual: boolean;
}

export interface ClosureMaterial {
  material: string;
  /** Truncado a 1 decimal. */
  kg: number;
}

/** Residuo que no va al gestor porque en el CT su destino no es valorización. */
export interface ClosureOutside {
  material: string;
  destination: Exclude<WasteDestination, 'valorizacion'>;
  /** Truncado a 1 decimal. */
  kg: number;
}

export interface ClosureCompany {
  /** id del perfil, o id del documento UNREGISTERED_CLIENT si es manual. */
  companyId: string;
  name: string;
  rut: string;
  isManual: boolean;
  materials: ClosureMaterial[];
  /** Suma de las filas truncadas. */
  totalKg: number;
  certNumbers: string[];
  /**
   * Lo que la empresa retiró ese mes pero no se envía al gestor (RESCON,
   * relleno). Solo informativo; no suma en `totalKg`. Ausente en cierres viejos.
   */
  outside?: ClosureOutside[];
  /**
   * Gestor que el CT ya indica para estos residuos. Va a ese gestor sin pasar
   * por la asignación por empresa. Ausente = lo decide el cierre.
   */
  fixedDestinationId?: string;
}

/** Fila de `monthly_closures`. */
export interface StoredClosure {
  id: string;
  period: string;
  destination_id: string;
  destination_name: string;
  companies: ClosureCompany[];
  total_kg: number;
  fingerprint: string;
  closed_by: string | null;
  closed_at: string;
}

/** companyId → id del gestor, o null para «No incluir». */
export type Assignment = Record<string, string | null>;

export const UNKNOWN_COMPANY_NAME = 'Empresa sin ficha';

/**
 * Los retiros de clientes manuales quedan a nombre del operario que los emitió;
 * la empresa real está en `unregistered_client_id`.
 */
export const companyIdOf = (doc: ClosureDoc): string => {
  if (doc.metadata?.unregistered_client_id) return doc.metadata.unregistered_client_id;
  // Los retiros comunitarios (CRC) también quedan a nombre del admin que los
  // emite. Sin esto, todas las comunidades del mes —la Corporación Municipal
  // incluida— se sumaban en una sola fila con el nombre del admin, que nadie
  // reconocía en el cierre y solía quedar en «No incluir».
  const community = communityNameOf(doc);
  if (community) return `comunidad:${community.toLocaleLowerCase('es').replace(/\s+/g, ' ')}`;
  return doc.user_id;
};

/** Nombre de la comunidad de un retiro comunitario, o '' si no lo es. */
export function communityNameOf(doc: ClosureDoc): string {
  const name = doc.metadata?.community_name;
  return typeof name === 'string' ? name.trim() : '';
}

const byText = (a: string, b: string) => a.localeCompare(b, 'es', { numeric: true });

/**
 * Gestor que el CT indica para un residuo (lo elige el operario al emitir).
 * null si no lo indica: los CT anteriores a este campo, o "por definir".
 */
export function gestorIdOf(item: any): string | null {
  const id = item?.gestor_id;
  return typeof id === 'string' && id.trim() ? id : null;
}

/** Identifica una fila del cierre: una empresa, o una empresa con gestor fijo. */
export const closureEntryKey = (c: Pick<ClosureCompany, 'companyId' | 'fixedDestinationId'>): string =>
  c.fixedDestinationId ? `${c.companyId}@${c.fixedDestinationId}` : c.companyId;

/**
 * Empresas del mes con lo que se envía al gestor.
 *
 * Solo entra lo VALORIZADO: el gestor (GCR) certifica valorización, y lo que el
 * CT marca como RESCON o relleno sanitario se va a otro lado. Si se sumara, el
 * cierre no cuadra con el que devuelve el gestor (pasó con la madera a RESCON).
 * Eso queda aparte en `outside`, para que se vea por qué no está.
 *
 * Si el CT dice a qué gestor fue cada residuo (cartón a SOREPA, plástico a
 * GCR), esos kilos salen en una fila propia con `fixedDestinationId` y van a
 * ese gestor. Antes la empresa entera iba al gestor que se le asignara, y el
 * cartón llevado a SOREPA terminaba en el cierre de GCR. `activeGestorIds`
 * descarta gestores desactivados: sus residuos vuelven a la asignación normal.
 */
export function buildClosureCompanies(
  docs: ClosureDoc[],
  directory: Record<string, CompanyInfo>,
  periodKey: string,
  activeGestorIds?: string[],
): ClosureCompany[] {
  const [year, month] = periodKey.split('-').map(Number);
  const range = monthRange(year, month - 1);
  const active = activeGestorIds ? new Set(activeGestorIds) : null;

  type Bucket = {
    companyId: string;
    fixed: string | null;
    isManual: boolean;
    /** Nombre a usar si la empresa no está en el directorio (comunidades). */
    fallbackName: string;
    // Cantidades por material, sin sumar: se truncan una a una, como en el CT.
    quantities: Record<string, number[]>;
    certs: Set<string>;
  };
  type OutsideAcc = Record<string, { material: string; destination: ClosureOutside['destination']; qtys: number[] }>;
  const buckets = new Map<string, Bucket>();
  // Lo que no va a ningún gestor, por empresa (no por fila).
  const outsideByCompany = new Map<string, OutsideAcc>();

  for (const doc of docs) {
    if (!isWithin(doc.created_at, range)) continue;

    const lines = wasteItemsOf(doc)
      .map(item => {
        const gestor = gestorIdOf(item);
        return {
          material: normalizeMaterialType(item),
          qty: parseQuantity(item?.quantity),
          destination: destinationOf(item),
          gestor: gestor && (!active || active.has(gestor)) ? gestor : null,
        };
      })
      .filter(l => l.qty > 0);
    if (lines.length === 0) continue;

    const id = companyIdOf(doc);
    const community = communityNameOf(doc);
    const isManual = !!doc.metadata?.unregistered_client_id || !!community;
    const cert = toTransportLabel(doc.metadata?.cert_number);
    for (const { material, qty, destination, gestor } of lines) {
      if (destination !== 'valorizacion') {
        const outside = outsideByCompany.get(id) ?? {};
        outsideByCompany.set(id, outside);
        const key = `${destination}|${material}`;
        (outside[key] ??= { material, destination, qtys: [] }).qtys.push(qty);
        continue;
      }
      const key = closureEntryKey({ companyId: id, fixedDestinationId: gestor ?? undefined });
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { companyId: id, fixed: gestor, isManual, fallbackName: community, quantities: {}, certs: new Set() };
        buckets.set(key, bucket);
      }
      (bucket.quantities[material] ??= []).push(qty);
      // El CT va a cada gestor al que mandó algo valorizado.
      if (cert) bucket.certs.add(cert);
    }
  }

  const companies: ClosureCompany[] = [];
  for (const bucket of buckets.values()) {
    const info = directory[bucket.companyId];
    const materials = Object.entries(bucket.quantities)
      .map(([material, qtys]) => ({ material, kg: sumTruncated(qtys) }))
      .filter(m => m.kg > 0)
      .sort((a, b) => b.kg - a.kg || byText(a.material, b.material));
    // Sin nada valorizado, la fila no tiene qué mandar al gestor.
    if (materials.length === 0) continue;

    companies.push({
      companyId: bucket.companyId,
      name: info?.name || bucket.fallbackName || UNKNOWN_COMPANY_NAME,
      rut: info?.rut || '',
      isManual: info?.isManual ?? bucket.isManual,
      materials,
      totalKg: sumTruncated(materials.map(m => m.kg)),
      certNumbers: [...bucket.certs].sort(byText),
      ...(bucket.fixed ? { fixedDestinationId: bucket.fixed } : {}),
    });
  }

  // Filas de la misma empresa juntas, primero la que decide el cierre.
  companies.sort((a, b) =>
    byText(a.name, b.name)
    || a.companyId.localeCompare(b.companyId)
    || (a.fixedDestinationId ?? '').localeCompare(b.fixedDestinationId ?? ''));

  // Lo que no va al gestor se muestra una vez por empresa, en su primera fila.
  const shown = new Set<string>();
  for (const company of companies) {
    if (shown.has(company.companyId)) continue;
    shown.add(company.companyId);
    const outside = Object.values(outsideByCompany.get(company.companyId) ?? {})
      .map(o => ({ material: o.material, destination: o.destination, kg: sumTruncated(o.qtys) }))
      .filter(o => o.kg > 0)
      .sort((a, b) => b.kg - a.kg || byText(a.material, b.material));
    if (outside.length > 0) company.outside = outside;
  }

  return companies;
}

/** Kilos del mes que NO van al gestor, por destino, de todas las empresas. */
export function outsideClosureKg(docs: ClosureDoc[], periodKey: string): Record<ClosureOutside['destination'], number> {
  const [year, month] = periodKey.split('-').map(Number);
  const range = monthRange(year, month - 1);
  const qtys: Record<ClosureOutside['destination'], number[]> = { rescon: [], relleno_sanitario: [] };
  for (const doc of docs) {
    if (!isWithin(doc.created_at, range)) continue;
    for (const item of wasteItemsOf(doc)) {
      const destination = destinationOf(item);
      const qty = parseQuantity(item?.quantity);
      if (destination !== 'valorizacion' && qty > 0) qtys[destination].push(qty);
    }
  }
  return { rescon: sumTruncated(qtys.rescon), relleno_sanitario: sumTruncated(qtys.relleno_sanitario) };
}

/** Une dos filas de la misma empresa que van al mismo gestor. */
function mergeRows(a: ClosureCompany, b: ClosureCompany): ClosureCompany {
  const kg = new Map<string, number[]>();
  for (const m of [...a.materials, ...b.materials]) kg.set(m.material, [...(kg.get(m.material) ?? []), m.kg]);
  const materials = [...kg]
    .map(([material, values]) => ({ material, kg: sumTruncated(values) }))
    .sort((x, y) => y.kg - x.kg || byText(x.material, y.material));
  const { fixedDestinationId: _drop, ...base } = a;
  const outside = a.outside ?? b.outside;
  return {
    ...base,
    materials,
    totalKg: sumTruncated(materials.map(m => m.kg)),
    certNumbers: [...new Set([...a.certNumbers, ...b.certNumbers])].sort(byText),
    ...(outside ? { outside } : {}),
  };
}

export function groupByDestination(
  companies: ClosureCompany[],
  assignment: Assignment,
): Map<string, ClosureCompany[]> {
  const groups = new Map<string, ClosureCompany[]>();
  for (const company of companies) {
    // El gestor que dice el CT manda sobre el que se le asigne a la empresa.
    const dest = company.fixedDestinationId ?? assignment[company.companyId];
    if (!dest) continue;
    const list = groups.get(dest) ?? [];
    // Si la empresa ya va a este gestor por otra fila, se fusionan: el gestor
    // debe verla una sola vez.
    const same = list.findIndex(c => c.companyId === company.companyId);
    if (same >= 0) list[same] = mergeRows(list[same], company);
    else list.push(company);
    groups.set(dest, list);
  }
  return groups;
}

/**
 * Filas (closureEntryKey) que existían cuando se guardó el cierre del mes. Se
 * leen de la huella, que se calcula sobre TODAS las filas, incluidas las que
 * quedaron en «No incluir». null si no se puede leer.
 */
function entriesAtClose(fingerprint: string): Set<string> | null {
  try {
    const parsed = JSON.parse(fingerprint);
    if (!Array.isArray(parsed)) return null;
    return new Set(parsed.map((row: any) => String(row?.[0])));
  } catch {
    return null;
  }
}

/**
 * Gestor sugerido para cada empresa. Si el mes ya se cerró, manda ese cierre:
 * lo que quedó fuera sigue fuera. Si no, el del cierre anterior más reciente en
 * que aparece la empresa, siempre que ese gestor siga activo.
 *
 * Excepción: una empresa que no existía en el mes cuando se cerró (su CT se
 * emitió o se corrigió después) no se dejó fuera a propósito. Antes quedaba en
 * «No incluir» sin que nadie lo decidiera y sus kilos desaparecían del cierre;
 * ahora recibe la sugerencia de meses anteriores, como si el mes no estuviera
 * cerrado.
 */
export function defaultAssignment(
  companies: ClosureCompany[],
  closures: StoredClosure[],
  activeDestinationIds: string[],
  periodKey: string,
): Assignment {
  const active = new Set(activeDestinationIds);
  const byRecent = (a: StoredClosure, b: StoredClosure) =>
    b.period.localeCompare(a.period) || b.closed_at.localeCompare(a.closed_at);
  const thisMonth = closures.filter(c => c.period === periodKey).sort(byRecent);
  const earlier = closures.filter(c => c.period < periodKey).sort(byRecent);
  const knownAtClose = thisMonth.length > 0 ? entriesAtClose(thisMonth[0].fingerprint) : null;

  const out: Assignment = {};
  for (const company of companies) {
    // Las filas con gestor fijo no se asignan.
    if (company.fixedDestinationId) continue;
    const isNewSinceClose = thisMonth.length > 0 && knownAtClose !== null && !knownAtClose.has(company.companyId);
    const source = thisMonth.length > 0 && !isNewSinceClose ? thisMonth : earlier;
    const last = source.find(c => c.companies.some(x => x.companyId === company.companyId && !x.fixedDestinationId));
    out[company.companyId] = last && active.has(last.destination_id) ? last.destination_id : null;
  }
  return out;
}

/** Un residuo del mes y a dónde fueron a parar sus kilos. */
export interface ReconRow {
  material: string;
  /** Kilos del mes, todos los destinos: la cifra de la tabla del Panel. */
  panelKg: number;
  /** En el cierre, repartido entre los gestores. */
  sentKg: number;
  /** Valorizado, pero de empresas en «No incluir». */
  excludedKg: number;
  /** RESCON o relleno sanitario: nunca va al gestor. */
  outsideKg: number;
  /** Lo que no explican las otras columnas (truncado de decimales). */
  roundingKg: number;
}

export interface ClosureReconciliation {
  rows: ReconRow[];
  /** Empresas en «No incluir» y cuánto dejan fuera. */
  excludedCompanies: { name: string; kg: number }[];
  totals: Omit<ReconRow, 'material'>;
}

/**
 * Cuadra el mes contra el Panel Mensual: por residuo, cuánto va a los gestores
 * y por qué falta el resto. Sin esto, un peso del Panel que no aparecía en el
 * cierre (una empresa en «No incluir», un ítem marcado relleno) no se podía
 * rastrear.
 *
 * `panelKg` se suma igual que el Panel (redondeo a 2 decimales del total) y el
 * cierre trunca ítem por ítem: la diferencia, de décimas, va en `roundingKg`.
 */
export function reconcileClosure(
  docs: ClosureDoc[],
  companies: ClosureCompany[],
  assignment: Assignment,
  periodKey: string,
): ClosureReconciliation {
  const [year, month] = periodKey.split('-').map(Number);
  const range = monthRange(year, month - 1);
  const round2 = (n: number) => Math.round(n * 100) / 100;

  const panel: Record<string, number> = {};
  const outside: Record<string, number[]> = {};
  for (const doc of docs) {
    if (!isWithin(doc.created_at, range)) continue;
    for (const item of wasteItemsOf(doc)) {
      const qty = parseQuantity(item?.quantity);
      if (qty <= 0) continue;
      const material = normalizeMaterialType(item);
      panel[material] = round2((panel[material] ?? 0) + qty);
      if (destinationOf(item) !== 'valorizacion') (outside[material] ??= []).push(qty);
    }
  }

  const sent: Record<string, number[]> = {};
  const excluded: Record<string, number[]> = {};
  const excludedByCompany = new Map<string, { name: string; kg: number[] }>();
  for (const company of companies) {
    const dest = company.fixedDestinationId ?? assignment[company.companyId];
    for (const m of company.materials) {
      ((dest ? sent : excluded)[m.material] ??= []).push(m.kg);
    }
    if (!dest) {
      const entry = excludedByCompany.get(company.companyId) ?? { name: company.name, kg: [] };
      entry.kg.push(company.totalKg);
      excludedByCompany.set(company.companyId, entry);
    }
  }

  const rows: ReconRow[] = Object.keys(panel).map(material => {
    const sentKg = sumTruncated(sent[material] ?? []);
    const excludedKg = sumTruncated(excluded[material] ?? []);
    const outsideKg = sumTruncated(outside[material] ?? []);
    const rest = round2(panel[material] - sentKg - excludedKg - outsideKg);
    return {
      material,
      panelKg: panel[material],
      sentKg,
      excludedKg,
      outsideKg,
      roundingKg: Math.abs(rest) < 0.0001 ? 0 : rest,
    };
  }).sort((a, b) => b.panelKg - a.panelKg || byText(a.material, b.material));

  const sum = (pick: (r: ReconRow) => number) => round2(rows.reduce((acc, r) => acc + pick(r), 0));
  return {
    rows,
    excludedCompanies: [...excludedByCompany.values()]
      .map(c => ({ name: c.name, kg: sumTruncated(c.kg) }))
      .sort((a, b) => b.kg - a.kg || byText(a.name, b.name)),
    totals: {
      panelKg: sum(r => r.panelKg),
      sentKg: sum(r => r.sentKg),
      excludedKg: sum(r => r.excludedKg),
      outsideKg: sum(r => r.outsideKg),
      roundingKg: sum(r => r.roundingKg),
    },
  };
}

/** Gestores que tenían cierre en el período y ya no reciben ninguna empresa. */
export function staleDestinationIds(
  closures: StoredClosure[],
  periodKey: string,
  keepIds: string[],
): string[] {
  const keep = new Set(keepIds);
  return closures
    .filter(c => c.period === periodKey && !keep.has(c.destination_id))
    .map(c => c.destination_id);
}

/** Huella estable del mes: cambia si cambia un kilo, un residuo o un CT. */
export function snapshotFingerprint(companies: ClosureCompany[]): string {
  const canonical = [...companies]
    .sort((a, b) => closureEntryKey(a).localeCompare(closureEntryKey(b)))
    .map(c => [
      closureEntryKey(c),
      [...c.materials].sort((a, b) => a.material.localeCompare(b.material)).map(m => [m.material, m.kg]),
      [...c.certNumbers].sort(),
    ]);
  return JSON.stringify(canonical);
}

export function closureTotalKg(companies: ClosureCompany[]): number {
  return sumTruncated(companies.map(c => c.totalKg));
}

// Los nombres los escribe cada cliente: un salto de línea o tabulación dentro
// del nombre descuadra la fila al leerla en Excel.
const cell = (value: string) => value.replace(/[\t\r\n]+/g, ' ').trim();

// Colores del Excel, los mismos del PDF del cierre.
const GREEN = '326105';
const GREEN_SOFT = 'EBF2E6';
const COMPANY_BG = 'F7FAF5';
const LINE = 'C9D6C0';
const GREY = '6B7280';

/**
 * Kilos del Excel del cierre como texto con punto decimal y sin separador de
 * miles: 1234.5, 2.0. GCR los pide así, y un número de Excel no sirve porque
 * Excel en español lo muestra con coma (1.234,5) por más formato que lleve.
 */
export const closureKgText = (kg: number): string => truncateTo(kg).toFixed(1);

/**
 * Hoja del Excel (.xlsx) que se envía a un gestor.
 *
 * Empresa, RUT y N° CT van en una celda combinada por empresa, centrada a lo
 * alto de sus residuos, para no repetir el nombre en cada fila. Kilos como
 * número, truncados.
 */
export function closureToSheet(
  destinationName: string,
  periodKey: string,
  companies: ClosureCompany[],
): XlsxSheet {
  const box = { border: LINE, valign: 'center' as const };
  const cols = 5;
  const blank = (s: XlsxStyle): XlsxCell[] => Array.from({ length: cols }, () => ({ v: '', s }));
  const total = closureTotalKg(companies);

  const rows: XlsxCell[][] = [
    [{ v: `Cierre mensual de residuos valorizados — ${periodLabel(periodKey)}`, s: { bold: true, size: 16, color: GREEN, valign: 'center' } }],
    [{ v: `Gestor: ${cell(destinationName)}  ·  ${companies.length} empresa(s)  ·  ${closureKgText(total)} kg`, s: { size: 11, color: GREY } }],
    [],
    ['Empresa', 'RUT', 'Residuo', 'Kg', 'N° CT'].map((v, i) => ({
      v, s: { bold: true, color: 'FFFFFF', fill: GREEN, border: GREEN, valign: 'center' as const, align: i === 3 ? 'right' as const : 'center' as const },
    })),
  ];
  const merges = ['A1:E1', 'A2:E2'];
  const rowHeights: Record<number, number> = { 0: 28, 3: 22 };

  for (const c of companies) {
    const first = rows.length;
    c.materials.forEach((m, i) => {
      rows.push([
        { v: i === 0 ? cell(c.name) : '', s: { ...box, bold: true, wrap: true, align: 'center', fill: COMPANY_BG } },
        { v: i === 0 ? cell(c.rut) : '', s: { ...box, align: 'center', fill: COMPANY_BG } },
        { v: cell(m.material), s: box },
        { v: closureKgText(m.kg), s: { ...box, align: 'right' } },
        { v: i === 0 ? c.certNumbers.join('\n') : '', s: { ...box, align: 'center', wrap: true, color: GREY, size: 10 } },
      ]);
    });
    rows.push([
      { v: '', s: { ...box, fill: COMPANY_BG } },
      { v: '', s: { ...box, fill: COMPANY_BG } },
      { v: 'Subtotal', s: { ...box, bold: true, fill: GREEN_SOFT, align: 'right' } },
      { v: closureKgText(c.totalKg), s: { ...box, bold: true, fill: GREEN_SOFT, align: 'right' } },
      { v: '', s: box },
    ]);
    // Empresa, RUT y CT ocupan todo el bloque: residuos + subtotal.
    const last = rows.length - 1;
    if (last > first) {
      for (const col of ['A', 'B', 'E']) merges.push(`${col}${first + 1}:${col}${last + 1}`);
    }
  }

  const totalStyle = { bold: true, size: 12, color: 'FFFFFF', fill: GREEN, border: GREEN, valign: 'center' as const };
  const totalRow = blank(totalStyle);
  totalRow[0] = { v: 'TOTAL', s: totalStyle };
  totalRow[3] = { v: closureKgText(total), s: { ...totalStyle, align: 'right' } };
  rowHeights[rows.length] = 22;
  merges.push(`A${rows.length + 1}:C${rows.length + 1}`);
  rows.push(totalRow);

  rows.push([]);
  merges.push(`A${rows.length + 1}:E${rows.length + 1}`);
  rows.push([{
    v: 'Solo residuos con destino valorización. Kilos truncados a un decimal, con punto decimal, igual que en los certificados de transporte. Generado por EcoNexo.',
    s: { italic: true, size: 9, color: GREY },
  }]);

  return {
    name: periodLabel(periodKey),
    rows,
    merges,
    rowHeights,
    freezeRows: 4,
    hideGridLines: true,
    colWidths: [38, 15, 24, 12, 16],
  };
}
