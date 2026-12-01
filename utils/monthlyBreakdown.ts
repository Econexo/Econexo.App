// Agregación mensual de residuos recuperados.
// Lógica pura y sin dependencias del DOM para poder testearla.

import { normalizeMaterialType, materialFactors, CO2_PER_TREE } from './materialCalculations';
import { mapToRepCategory, REP_CATEGORY_LABELS } from './materialMapping';
import { isValorized, summarizeByDestination, parseQuantity, destinationOf, type DestinationTotals } from './wasteClassification';
import { toTransportLabel } from './documentTypes';
import { truncateTo, sumTruncated } from './formatKg';
import type { MonthlyMaterialRow } from '../types';
import type { XlsxSheet, XlsxValue } from './xlsx';

export const MONTH_NAMES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

/** Un documento CR tal como llega de Supabase (solo lo que necesitamos). */
export interface CrDoc {
  created_at: string;
  metadata?: { waste_details?: unknown } | null;
}

export interface MonthlyImpact {
  co2: number;      // kg CO2e evitados
  water: number;    // litros ahorrados
  energy: number;   // kWh ahorrados
  trees: number;    // árboles equivalentes
}

export interface MonthlySummary {
  /** Clave 'YYYY-MM' del período. */
  periodKey: string;
  totalKg: number;
  /** Kilos separados por destino. `valorizacion` es la cifra principal. */
  destinations: DestinationTotals;
  materials: MonthlyMaterialRow[];
  impact: MonthlyImpact;
  /** Nº de certificados de transporte que componen el mes. */
  docCount: number;
}

/** Clave 'YYYY-MM' de una fecha ISO, en hora local. */
export function periodKeyOf(isoDate: string): string | null {
  const d = new Date(isoDate);
  if (isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function periodLabel(periodKey: string): string {
  const [y, m] = periodKey.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

/** waste_details puede venir como array, objeto suelto o nada. */
function itemsOf(doc: CrDoc): any[] {
  const details = doc.metadata?.waste_details;
  if (Array.isArray(details)) return details;
  if (details) return [details];
  return [];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Agrupa los documentos por mes y devuelve, para cada material del mes,
 * los kilos, su participación y el impacto ambiental evitado.
 */
export function buildMonthlyBreakdown(docs: CrDoc[]): Map<string, MonthlySummary> {
  const byPeriod = new Map<string, {
    kg: Record<string, number>;
    // Kilos valorizados por material: solo estos generan impacto evitado.
    valorizedKg: Record<string, number>;
    items: any[];
    docs: Set<number>;
  }>();

  docs.forEach((doc, index) => {
    const key = periodKeyOf(doc.created_at);
    if (!key) return;

    let bucket = byPeriod.get(key);
    if (!bucket) {
      bucket = { kg: {}, valorizedKg: {}, items: [], docs: new Set() };
      byPeriod.set(key, bucket);
    }

    const items = itemsOf(doc);
    if (items.length === 0) return;
    bucket.docs.add(index);

    for (const item of items) {
      const qty = parseQuantity(item?.quantity);
      if (qty <= 0) continue;
      const material = normalizeMaterialType(item);
      bucket.kg[material] = round2((bucket.kg[material] ?? 0) + qty);
      if (isValorized(item)) {
        bucket.valorizedKg[material] = round2((bucket.valorizedKg[material] ?? 0) + qty);
      }
      bucket.items.push(item);
    }
  });

  const result = new Map<string, MonthlySummary>();

  for (const [periodKey, bucket] of byPeriod) {
    const totalKg = round2(Object.values(bucket.kg).reduce((a, b) => a + b, 0));

    const impact: MonthlyImpact = { co2: 0, water: 0, energy: 0, trees: 0 };

    const materials: MonthlyMaterialRow[] = Object.entries(bucket.kg)
      .filter(([, kg]) => kg > 0)
      .sort(([, a], [, b]) => b - a)
      .map(([material, kg]) => {
        const f = materialFactors[material] ?? materialFactors['Otros'];
        // El impacto se acredita solo sobre los kilos valorizados de ese
        // material: lo que se enterró no ahorra agua, energía ni emisiones.
        const valorizado = bucket.valorizedKg[material] ?? 0;
        const co2 = round2(valorizado * f.co2);
        const water = round2(valorizado * f.water);
        const energy = round2(valorizado * f.energy);

        impact.co2 += co2;
        impact.water += water;
        impact.energy += energy;

        const rep = mapToRepCategory(material);

        return {
          material,
          kg,
          share: totalKg > 0 ? round2((kg / totalKg) * 100) : 0,
          co2,
          water,
          energy,
          repCategory: rep ? REP_CATEGORY_LABELS[rep] : null,
        };
      });

    impact.co2 = round2(impact.co2);
    impact.water = round2(impact.water);
    impact.energy = round2(impact.energy);
    impact.trees = Math.round(impact.co2 / CO2_PER_TREE);

    result.set(periodKey, {
      periodKey,
      totalKg,
      destinations: summarizeByDestination(bucket.items),
      materials,
      impact,
      docCount: bucket.docs.size,
    });
  }

  return result;
}

/** Resumen vacío, para meses sin movimientos. */
export function emptySummary(periodKey: string): MonthlySummary {
  return {
    periodKey,
    totalKg: 0,
    destinations: { total: 0, valorizacion: 0, relleno_sanitario: 0, rescon: 0, tasaValorizacion: 0 },
    materials: [],
    impact: { co2: 0, water: 0, energy: 0, trees: 0 },
    docCount: 0,
  };
}

/** Mes anterior a 'YYYY-MM'. */
export function previousPeriod(periodKey: string): string {
  const [y, m] = periodKey.split('-').map(Number);
  return m === 1
    ? `${y - 1}-12`
    : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** Variación porcentual mes contra mes. null si el mes anterior fue 0. */
export function monthOverMonth(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

/** Los `count` períodos que terminan en `periodKey`, del más antiguo al más reciente. */
export function trailingPeriods(periodKey: string, count: number): string[] {
  const out: string[] = [];
  let cursor = periodKey;
  for (let i = 0; i < count; i++) {
    out.unshift(cursor);
    cursor = previousPeriod(cursor);
  }
  return out;
}

/** Desglose del mes como hoja de Excel (.xlsx). Cifras como número, truncadas a 1 decimal. */
export function breakdownToSheet(summary: MonthlySummary, periodKey: string): XlsxSheet {
  const head = ['Material', 'Kg recuperados', '% del mes', 'CO2e evitado (kg)', 'Agua ahorrada (L)', 'Energía ahorrada (kWh)', 'Categoría Ley REP'];
  // Un decimal y truncado, igual que en pantalla y que el comprobante del gestor.
  const d1 = (n: number) => truncateTo(n);

  const rows: XlsxValue[][] = summary.materials.map(r => [
    r.material,
    d1(r.kg),
    d1(r.share),
    d1(r.co2),
    d1(r.water),
    d1(r.energy),
    r.repCategory ?? 'No aplica',
  ]);
  const total: XlsxValue[] = [
    'TOTAL',
    // Suma de las filas ya truncadas, para que la columna cuadre.
    sumTruncated(summary.materials.map(m => m.kg)),
    100,
    d1(summary.impact.co2),
    d1(summary.impact.water),
    d1(summary.impact.energy),
    '',
  ];
  const all = [head, ...rows, total];
  return { name: periodLabel(periodKey), rows: all, boldRows: [0, all.length - 1], colWidths: [20, 16, 11, 18, 18, 22, 24] };
}

/** Un ítem de CT que suma a un residuo del mes. */
export interface MaterialSource {
  /** ISO del documento. */
  createdAt: string;
  certNumber: string;
  /** Dueño del documento (el operario, si es un cliente manual). */
  userId: string;
  /** Cliente manual al que corresponde el retiro, si aplica. */
  unregisteredClientId?: string;
  /** Comunidad del retiro comunitario (CRC), si aplica. */
  communityName?: string;
  kg: number;
  /** Lo que dice el CT, tal cual: sirve para ver por qué cayó en este residuo. */
  wasteType: string;
  description: string;
  destination: string;
}

/**
 * De qué CT salen los kilos de un residuo en un mes. Para rastrear una cifra
 * del Panel que no cuadra: un ítem mal clasificado, un kilo de más, un CT
 * duplicado.
 */
export function materialSources(
  docs: (CrDoc & { user_id?: string })[],
  periodKey: string,
  material: string,
): MaterialSource[] {
  const out: MaterialSource[] = [];
  for (const doc of docs) {
    if (periodKeyOf(doc.created_at) !== periodKey) continue;
    const meta: any = doc.metadata ?? {};
    for (const item of itemsOf(doc)) {
      if (normalizeMaterialType(item) !== material) continue;
      const kg = parseQuantity(item?.quantity);
      if (kg <= 0) continue;
      out.push({
        createdAt: doc.created_at,
        certNumber: toTransportLabel(meta.cert_number) || '',
        userId: doc.user_id ?? '',
        unregisteredClientId: meta.unregistered_client_id || undefined,
        communityName: typeof meta.community_name === 'string' && meta.community_name.trim() ? meta.community_name.trim() : undefined,
        kg,
        wasteType: String(item?.waste_type ?? item?.type ?? ''),
        description: String(item?.description ?? ''),
        destination: destinationOf(item),
      });
    }
  }
  return out.sort((a, b) => b.kg - a.kg || a.createdAt.localeCompare(b.createdAt));
}
