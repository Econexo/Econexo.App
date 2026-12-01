import React from 'react';
import { AdminUserProfile, WasteItem, WASTE_CATEGORIES } from './types';
import { WASTE_DESTINATIONS, defaultDestinationFor, DESTINATION_LABELS } from '../../utils/wasteClassification';
import type { WasteDestination } from '../../utils/wasteClassification';
import type { TransportistaOption } from '../../services/transportistas';
import GestorPicker, { type GestorOption } from './GestorPicker';

interface CurrentWaste {
    waste_type: string;
    description: string;
    quantity: string;
    unit: string;
    destination?: string;
}

interface GenerateCRModalProps {
    show: boolean;
    selectedUser: AdminUserProfile | null;
    onUserChange: (user: AdminUserProfile) => void;
    withdrawalDate: string;
    onDateChange: (date: string) => void;
    wasteItems: WasteItem[];
    currentWaste: CurrentWaste;
    onCurrentWasteChange: (waste: CurrentWaste) => void;
    onAddItem: () => void;
    onRemoveItem: (index: number) => void;
    /** Transportistas activos. Vacío = el certificado imprime la resolución de EcoNexo. */
    transportistas: TransportistaOption[];
    selectedTransportistaId: string;
    onTransportistaChange: (id: string) => void;
    /** Gestores activos (Destinos CGM) para indicar a dónde fue lo valorizado. */
    gestores: GestorOption[];
    gestorId: string;
    onGestorChange: (id: string) => void;
    onGenerate: () => void;
    onClose: () => void;
}

const GenerateCRModal: React.FC<GenerateCRModalProps> = ({
    show,
    selectedUser,
    onUserChange,
    withdrawalDate,
    onDateChange,
    wasteItems,
    currentWaste,
    onCurrentWasteChange,
    onAddItem,
    onRemoveItem,
    onGenerate,
    onClose,
    transportistas,
    selectedTransportistaId,
    onTransportistaChange,
    gestores,
    gestorId,
    onGestorChange,
}) => {
    if (!show || !selectedUser) return null;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center px-4">
            <div className="absolute inset-0 bg-black/60 backdrop-blur-md" onClick={onClose}></div>
            <div className="relative bg-white/90 backdrop-blur-2xl w-full max-w-[380px] rounded-[32px] p-8 border border-white/80 shadow-2xl animate-in zoom-in duration-200 overflow-y-auto max-h-[90vh]">
                <h3 className="text-xl font-display font-black mb-6 text-gray-900">Generar Certificado</h3>
                <div className="space-y-6">
                    {/* Company Data */}
                    <div className="space-y-3">
                        <h4 className="text-[0.625rem] font-black uppercase tracking-[0.2em] text-primary">Datos de la Empresa</h4>
                        <input
                            className="w-full bg-white/50 border border-white/60 rounded-xl px-4 py-3 text-sm focus:border-primary/50 outline-none font-bold text-gray-900"
                            value={selectedUser.company_name}
                            onChange={(e) => onUserChange({ ...selectedUser, company_name: e.target.value })}
                        />
                        <div className="grid grid-cols-2 gap-3">
                            <input
                                className="w-full bg-white/50 border border-white/60 rounded-xl px-4 py-3 text-sm focus:border-primary/50 outline-none font-bold text-gray-900"
                                value={selectedUser.rut}
                                onChange={(e) => onUserChange({ ...selectedUser, rut: e.target.value })}
                            />
                            <input
                                className="w-full bg-white/50 border border-white/60 rounded-xl px-4 py-3 text-sm focus:border-primary/50 outline-none font-bold text-gray-900"
                                value={selectedUser.address}
                                onChange={(e) => onUserChange({ ...selectedUser, address: e.target.value })}
                            />
                        </div>
                    </div>

                    {/* Withdrawal Date */}
                    <div className="space-y-3">
                        <h4 className="text-[0.625rem] font-black uppercase tracking-[0.2em] text-primary">Fecha del Retiro</h4>
                        <input
                            type="date"
                            className="w-full bg-white/50 border border-white/60 rounded-xl px-4 py-3 text-sm focus:border-primary/50 outline-none font-bold text-gray-900 shadow-inner"
                            value={withdrawalDate}
                            onChange={(e) => onDateChange(e.target.value)}
                        />
                    </div>

                    {/* Transportista: de su ficha sale la resolución sanitaria del PDF */}
                    {transportistas.length > 0 && (
                        <div className="space-y-3">
                            <h4 className="text-[0.625rem] font-black uppercase tracking-[0.2em] text-primary">Transportista</h4>
                            <select
                                className="w-full bg-white/50 border border-white/60 rounded-xl px-4 py-3 text-sm focus:border-primary/50 outline-none font-bold text-gray-900"
                                value={selectedTransportistaId}
                                onChange={(e) => onTransportistaChange(e.target.value)}
                            >
                                {transportistas.map(t => (
                                    <option key={t.id} value={t.id}>{t.name}</option>
                                ))}
                            </select>
                            {(() => {
                                const chosen = transportistas.find(t => t.id === selectedTransportistaId);
                                return chosen ? (
                                    <p className="text-[0.5625rem] text-gray-400 font-bold uppercase tracking-wider">
                                        Resolución N° : {chosen.resolution}
                                    </p>
                                ) : null;
                            })()}
                        </div>
                    )}

                    <div className="h-px bg-gray-200"></div>

                    {/* Waste Details */}
                    <div className="space-y-3">
                        <h4 className="text-[0.625rem] font-black uppercase tracking-[0.2em] text-primary">Detalle de Residuos</h4>

                        {wasteItems.length > 0 && (
                            <div className="bg-white/50 rounded-xl overflow-hidden border border-white/60">
                                {wasteItems.map((item, idx) => (
                                    <div key={idx} className="flex justify-between items-center p-3 border-b border-gray-100 last:border-0 text-xs">
                                        <div>
                                            <p className="font-bold text-gray-900">{item.quantity} {item.unit} - {item.waste_type}</p>
                                            <p className="text-gray-500 text-[0.625rem]">
                                                {DESTINATION_LABELS[(item as any).destination as WasteDestination]
                                                    ?? DESTINATION_LABELS[defaultDestinationFor(item.waste_type)]}
                                                {(item as any).gestor_name ? ` → ${(item as any).gestor_name}` : ''}
                                                {item.description ? ` · ${item.description}` : ''}
                                            </p>
                                        </div>
                                        <button
                                            onClick={() => onRemoveItem(idx)}
                                            className="text-red-500 hover:bg-red-50 rounded-full p-1"
                                        >
                                            <span className="material-symbols-outlined text-sm">delete</span>
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}

                        {/* Add Waste Form */}
                        <div className="p-3 bg-white/50 rounded-xl border border-white/60 border-dashed space-y-3 text-xs">
                            <select
                                className="w-full bg-transparent border border-gray-300 rounded-xl px-4 py-3 outline-none font-bold text-gray-900"
                                value={currentWaste.waste_type}
                                onChange={(e) => onCurrentWasteChange({
                                    ...currentWaste,
                                    waste_type: e.target.value,
                                    destination: defaultDestinationFor(e.target.value),
                                })}
                            >
                                <option value="">Seleccionar...</option>
                                {WASTE_CATEGORIES.map(cat => (
                                    <option key={cat.value} value={cat.value}>{cat.label}</option>
                                ))}
                            </select>
                            <div className="space-y-1.5">
                                <p className="text-[0.5625rem] font-black uppercase tracking-widest text-gray-400">Destino</p>
                                <div className="grid grid-cols-3 gap-1.5">
                                    {WASTE_DESTINATIONS.map(d => {
                                        const active = (currentWaste.destination
                                            || defaultDestinationFor(currentWaste.waste_type)) === d.value;
                                        return (
                                            <button
                                                key={d.value}
                                                type="button"
                                                title={d.description}
                                                onClick={() => onCurrentWasteChange({ ...currentWaste, destination: d.value })}
                                                className={`py-2 px-1 rounded-lg text-[0.5625rem] font-black uppercase tracking-wide border transition-all ${active
                                                    ? 'text-white border-transparent'
                                                    : 'bg-white/60 text-gray-500 border-gray-200'}`}
                                                style={active ? { backgroundColor: d.color } : undefined}
                                            >
                                                {d.short}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                            {(currentWaste.destination || defaultDestinationFor(currentWaste.waste_type)) === 'valorizacion' && (
                                <GestorPicker
                                    gestores={gestores}
                                    value={gestorId}
                                    onChange={onGestorChange}
                                    className="w-full bg-transparent border border-gray-300 rounded-xl px-4 py-3 outline-none font-bold text-gray-900"
                                />
                            )}
                            <input
                                className="w-full bg-transparent border border-gray-300 rounded-xl px-4 py-3 outline-none font-bold text-gray-900"
                                placeholder="Descripción"
                                value={currentWaste.description}
                                onChange={(e) => onCurrentWasteChange({ ...currentWaste, description: e.target.value })}
                            />
                            <div className="grid grid-cols-2 gap-3">
                                <input
                                    type="number"
                                    className="w-full bg-transparent border border-gray-300 rounded-xl px-4 py-3 outline-none font-bold text-gray-900"
                                    placeholder="Cantidad"
                                    value={currentWaste.quantity}
                                    onChange={(e) => onCurrentWasteChange({ ...currentWaste, quantity: e.target.value })}
                                />
                                <input
                                    className="w-full bg-transparent border border-gray-300 rounded-xl px-4 py-3 outline-none font-bold text-gray-900"
                                    placeholder="Unidad"
                                    value={currentWaste.unit}
                                    onChange={(e) => onCurrentWasteChange({ ...currentWaste, unit: e.target.value })}
                                />
                            </div>
                            <button
                                onClick={onAddItem}
                                className="w-full py-2 bg-gray-100 hover:bg-gray-200 rounded-lg font-bold uppercase tracking-widest flex items-center justify-center gap-2 text-gray-600 transition-colors"
                            >
                                <span className="material-symbols-outlined text-sm">add</span>Agregar
                            </button>
                        </div>
                    </div>

                    {/* Actions */}
                    <div className="pt-2">
                        <button
                            onClick={onGenerate}
                            className="w-full py-4 bg-primary text-background-dark rounded-2xl font-display font-black uppercase tracking-widest shadow-glow active:scale-95 transition-transform"
                        >
                            Emitir Certificado ({wasteItems.length})
                        </button>
                        <button
                            onClick={onClose}
                            className="w-full py-3 text-gray-500 hover:text-gray-900 text-[0.625rem] font-black uppercase tracking-widest mt-2 transition-colors"
                        >
                            Cancelar
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default GenerateCRModal;
