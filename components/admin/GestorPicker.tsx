// Gestor al que se llevó un residuo valorizado (SOREPA, GCR, …).
// Lo usan los dos formularios de emisión del CT. El cierre mensual manda esos
// kilos directo a este gestor; "Por definir" deja que lo decida el cierre.

import React from 'react';

export interface GestorOption {
    id: string;
    name: string;
}

interface GestorPickerProps {
    gestores: GestorOption[];
    value: string;
    onChange: (id: string) => void;
    className?: string;
}

const GestorPicker: React.FC<GestorPickerProps> = ({ gestores, value, onChange, className = '' }) => {
    if (gestores.length === 0) return null;
    return (
        <div className="space-y-1.5">
            <label htmlFor="ct-gestor" className="block text-[0.5625rem] font-black uppercase tracking-widest text-gray-400">
                Gestor que recibe
            </label>
            <select
                id="ct-gestor"
                value={value}
                onChange={(e) => onChange(e.target.value)}
                className={className}
            >
                <option value="">Por definir en el cierre</option>
                {gestores.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
        </div>
    );
};

/**
 * Copia el gestor elegido al ítem. Solo lo valorizado va a un gestor: si el
 * destino es RESCON o relleno, el ítem se guarda sin gestor.
 */
export function withGestor<T extends { destination?: string }>(
    item: T,
    gestorId: string,
    gestores: GestorOption[],
): T & { gestor_id?: string; gestor_name?: string } {
    const { gestor_id: _id, gestor_name: _name, ...rest } = item as any;
    const gestor = gestores.find(g => g.id === gestorId);
    if (!gestor || (item.destination && item.destination !== 'valorizacion')) return rest;
    return { ...rest, gestor_id: gestor.id, gestor_name: gestor.name };
}

export default GestorPicker;
