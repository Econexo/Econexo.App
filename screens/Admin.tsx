import React, { useState, useEffect } from 'react';
import { DOC_TYPE, TRANSPORTE_TYPES, isTransportDoc, toTransportLabel } from '../utils/documentTypes';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../services/supabase';
import { monthRange, todayLocalDate } from '../utils/dateRange';
import { issueTransportCertificate } from '../services/certificateService';
import { fetchActiveTransportistas, TransportistaOption } from '../services/transportistas';
import { bulkUploadDocuments } from '../services/bulkDocumentUpload';
import { WEIGH_TICKET_TYPE, parseTicketKg, buildWeighTicket, type WeighTicket } from '../utils/weighTicket';
import type { WasteDestination } from '../utils/wasteClassification';
import { useToast } from '../components/ui/Toast';
import { useConfirm } from '../components/ui/ConfirmDialog';
import Navbar from '../components/Navbar';
import { generateCT, generateEcoReport, generateCGM } from '../services/pdfGenerator';
import CommunityWithdrawalsManager from '../components/CommunityWithdrawalsManager';
import DocumentEditor from '../components/DocumentEditor';
import ClientOverviewModal from '../components/ClientOverviewModal';
import UnregisteredClientsManager, { UnregisteredClient } from '../components/UnregisteredClientsManager';

// Admin subcomponents
import MonthlyGenModal, { CgmDestinationOption } from '../components/admin/MonthlyGenModal';
import CgmDestinationsManager from '../components/admin/CgmDestinationsManager';
import TransportistasManager from '../components/admin/TransportistasManager';
import UploadDocumentModal from '../components/admin/UploadDocumentModal';
import { withGestor } from '../components/admin/GestorPicker';
import GenerateCRModal from '../components/admin/GenerateCRModal';
import PendingDocsList from '../components/admin/PendingDocsList';
import SupportTicketsList from '../components/admin/SupportTicketsList';
import UsersList from '../components/admin/UsersList';
import DocumentsHistory from '../components/admin/DocumentsHistory';
import FixCertificatesModal from '../components/admin/FixCertificatesModal';
import { AdminUserProfile, AdminDocument, SupportTicket, WasteItem, AdminPath } from '../components/admin/types';

const Admin: React.FC = () => {
    const navigate = useNavigate();
    const toast = useToast();
    const confirm = useConfirm();
    const [users, setUsers] = useState<AdminUserProfile[]>([]);
    const [pendingDocs, setPendingDocs] = useState<AdminDocument[]>([]);
    const [supportTickets, setSupportTickets] = useState<SupportTicket[]>([]);
    const [generatedCerts, setGeneratedCerts] = useState<AdminDocument[]>([]);
    const [loading, setLoading] = useState(true);
    const [selectedUser, setSelectedUser] = useState<AdminUserProfile | null>(null);

    // Modal visibility
    const [showCRModal, setShowCRModal] = useState(false);
    const [showDocEditor, setShowDocEditor] = useState(false);
    const [showMonthlyGenModal, setShowMonthlyGenModal] = useState(false);
    const [showUploadModal, setShowUploadModal] = useState(false);
    const [showClientOverview, setShowClientOverview] = useState(false);
    const [showUnregisteredClients, setShowUnregisteredClients] = useState(false);
    const [showFixCerts, setShowFixCerts] = useState(false);
    const [showCommunityManager, setShowCommunityManager] = useState(false);
    const [clientOverviewUser, setClientOverviewUser] = useState<AdminUserProfile | null>(null);

    // CR modal state
    const [wasteItems, setWasteItems] = useState<WasteItem[]>([]);
    const [withdrawalDate, setWithdrawalDate] = useState<string>(todayLocalDate());
    const [currentWaste, setCurrentWaste] = useState<{ waste_type: string; description: string; quantity: string; unit: string; destination?: string }>({ waste_type: '', description: '', quantity: '', unit: 'Kg' });
    // Gestor al que se llevó lo valorizado. Se mantiene entre ítems: lo normal
    // es que varios residuos del retiro vayan al mismo.
    const [ctGestorId, setCtGestorId] = useState('');

    // Monthly gen state
    const [selectedMonthGen, setSelectedMonthGen] = useState(new Date().getMonth());
    const [selectedYearGen, setSelectedYearGen] = useState(new Date().getFullYear());

    // CGM authorized destinations
    const [cgmDestinations, setCgmDestinations] = useState<CgmDestinationOption[]>([]);
    const [selectedDestIds, setSelectedDestIds] = useState<string[]>([]);
    const [showDestinationsManager, setShowDestinationsManager] = useState(false);

    // Transportistas: de su ficha sale la resolución sanitaria que declara el CT.
    const [transportistas, setTransportistas] = useState<TransportistaOption[]>([]);
    const [selectedTransportistaId, setSelectedTransportistaId] = useState('');
    const [showTransportistasManager, setShowTransportistasManager] = useState(false);

    // Upload modal state: varios archivos × varias empresas.
    const [uploadFiles, setUploadFiles] = useState<File[]>([]);
    const [uploadUserIds, setUploadUserIds] = useState<string[]>([]);
    const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null);
    const [uploadDate, setUploadDate] = useState<string>(todayLocalDate());
    const [uploadType, setUploadType] = useState('declaration');
    const [uploadSource, setUploadSource] = useState<'gestor' | 'econexo'>('gestor');
    const [uploadTicketKg, setUploadTicketKg] = useState('');
    const [uploadTicketDest, setUploadTicketDest] = useState<WasteDestination>('relleno_sanitario');

    // Unregistered clients
    const [unregisteredClients, setUnregisteredClients] = useState<{ id: string; company_name: string; rut: string; address: string }[]>([]);

    // Folder navigation
    const [adminPath, setAdminPath] = useState<AdminPath>({ level: 'home' });

    useEffect(() => {
        checkAdmin();
        fetchAdminData();
        fetchCgmDestinations();
        loadTransportistas();
    }, []);

    const fetchCgmDestinations = async () => {
        const { data } = await supabase
            .from('cgm_destinations')
            .select('id, name, rut, resolution')
            .eq('active', true)
            .order('created_at', { ascending: true });
        setCgmDestinations(data || []);
    };

    // El primero activo queda preseleccionado (la semilla es EcoNexo), y una
    // recarga no pierde el que el operario ya había elegido.
    const loadTransportistas = async () => {
        const list = await fetchActiveTransportistas();
        setTransportistas(list);
        setSelectedTransportistaId(prev =>
            prev && list.some(t => t.id === prev) ? prev : (list[0]?.id || ''));
    };

    const checkAdmin = async () => {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) { navigate('/'); return; }
        const { data: profile } = await supabase.from('profiles').select('is_admin').eq('id', user.id).single();
        if (!profile?.is_admin) navigate('/dashboard');
    };

    const fetchAdminData = async () => {
        try {
            setLoading(true);

            const { data: profiles } = await supabase.from('profiles').select('*');
            const profileMap = new Map((profiles || []).map((p: any) => [p.id, p]));

            const { data: docs } = await supabase.from('documents').select('*').eq('verified', false);
            const finalDocs = (docs || []).map((doc: any) => ({ ...doc, profiles: profileMap.get(doc.user_id) || null }));

            const { data: tickets } = await supabase.from('support_tickets').select('*').order('created_at', { ascending: false });
            const finalTickets = (tickets || []).map((t: any) => ({ ...t, profiles: profileMap.get(t.user_id) || null }));

            const { data: certs } = await supabase.from('documents').select('*').in('type', [...TRANSPORTE_TYPES, 'report', 'pdf', 'custom', 'CGM', 'guia', 'oc', 'ticket_pesaje', 'cdf', 'declaration', 'legal', DOC_TYPE.RECEPCION_ACOPIO]).order('created_at', { ascending: false });

            const { data: unregDocs } = await supabase.from('documents').select('id, metadata').eq('type', 'UNREGISTERED_CLIENT');
            const unregClients = (unregDocs || []).map((d: any) => ({
                id: d.id,
                company_name: d.metadata?.company_name || 'Sin Nombre',
                rut: d.metadata?.rut || '',
                address: d.metadata?.address || '',
            }));
            const unregClientMap = new Map(unregClients.map((c: any) => [c.id, c]));

            const finalCerts = (certs || []).map((cert: any) => {
                const isUnreg = !!cert.metadata?.unregistered_client_id;
                const clientId = isUnreg ? cert.metadata.unregistered_client_id : cert.user_id;
                const unregClient = isUnreg ? unregClientMap.get(clientId) : null;
                const companyName = isUnreg
                    ? (unregClient?.company_name || 'Cliente Manual')
                    : (profileMap.get(cert.user_id)?.company_name || 'Desconocido');
                return { ...cert, profiles: profileMap.get(cert.user_id) || null, _clientId: clientId, _companyName: companyName, _isUnregistered: isUnreg };
            });

            setUnregisteredClients(unregClients);
            setUsers(profiles || []);
            setPendingDocs(finalDocs);
            setSupportTickets(finalTickets);
            setGeneratedCerts(finalCerts);
        } catch (err) {
            console.error('fetchAdminData error:', err);
        } finally {
            setLoading(false);
        }
    };

    const updateTicketStatus = async (ticketId: string, newStatus: string) => {
        try {
            const { error } = await supabase.from('support_tickets').update({ status: newStatus }).eq('id', ticketId);
            if (error) throw error;
            fetchAdminData();
        } catch (err: any) {
            console.error('Error updating ticket:', err);
            toast.error(err.message);
        }
    };

    const validateDoc = async (docId: string) => {
        try {
            setPendingDocs(prev => prev.filter(d => d.id !== docId));
            const { error } = await supabase.from('documents').update({ verified: true }).eq('id', docId);
            if (error) { await fetchAdminData(); throw error; }
            fetchAdminData();
            toast.success('Documento validado y publicado exitosamente.');
        } catch (err: any) {
            console.error('Error validating document:', err);
            toast.error(err.message);
            fetchAdminData();
        }
    };

    const handleAddWasteItem = () => {
        if (!currentWaste.waste_type || !currentWaste.quantity) return;
        setWasteItems([...wasteItems, withGestor({ ...currentWaste, quantity: Number(currentWaste.quantity) }, ctGestorId, cgmDestinations)]);
        setCurrentWaste({ waste_type: '', description: '', quantity: '', unit: 'Kg' });
    };

    const handleRemoveWasteItem = (index: number) => {
        setWasteItems(wasteItems.filter((_, i) => i !== index));
    };

    const handleGenerateCR = async () => {
        if (!selectedUser || wasteItems.length === 0) { toast.warning('Debes agregar al menos un ítem.'); return; }

        try {
            const { certNumber, pointsAwarded, totalKg } = await issueTransportCertificate({
                client: {
                    id: selectedUser.id,
                    company_name: selectedUser.company_name,
                    rut: selectedUser.rut,
                    address: selectedUser.address,
                    full_name: (selectedUser as any).full_name,
                    company_email: selectedUser.company_email,
                    is_unregistered: selectedUser.is_unregistered,
                },
                items: wasteItems,
                withdrawalDate,
                issuedFrom: 'admin',
                transporter: transportistas.find(t => t.id === selectedTransportistaId) || null,
            });

            setShowCRModal(false);
            setWasteItems([]);
            fetchAdminData();
            toast.success(
                `${certNumber} generado por ${totalKg.toLocaleString('es-CL')} kg` +
                (pointsAwarded > 0 ? ` y ${pointsAwarded} Eco-Puntos otorgados.` : '.')
            );
        } catch (err: any) {
            toast.error('Error al emitir el certificado: ' + (err.message || 'desconocido'));
        }
    };

    // Opens an uploaded/scanned file: content_url is either a full public URL
    // (bucket "documents") or a storage path (bucket "scanned-docs") needing a signed URL.
    const openStoredFile = async (contentUrl?: string) => {
        if (!contentUrl) { toast.warning('Este documento no tiene un archivo para abrir.'); return; }
        if (/^https?:\/\//i.test(contentUrl)) { window.open(contentUrl, '_blank'); return; }
        const { data, error } = await supabase.storage.from('scanned-docs').createSignedUrl(contentUrl, 60);
        if (error || !data?.signedUrl) { toast.error('No se pudo abrir el documento escaneado.'); return; }
        window.open(data.signedUrl, '_blank');
    };

    const handleViewCertificate = async (doc: AdminDocument, action: 'preview' | 'save' = 'preview') => {
        // Uploaded/scanned documents have no waste_details — open the stored file instead.
        if (!doc.metadata?.waste_details) {
            await openStoredFile((doc as any).content_url);
            return;
        }

        let profileData: { company_name: string; rut: string; address: string };
        if (doc._isUnregistered || doc.metadata?.unregistered_client_id) {
            const unregId = doc.metadata.unregistered_client_id;
            const unregEntry = unregisteredClients.find(c => c.id === unregId);
            // Try getting address from: 1) CR metadata, 2) in-memory unregistered client map, 3) fetch from DB
            let clientAddress = doc.metadata?.address || '';
            if (!clientAddress && unregEntry?.address) {
                clientAddress = unregEntry.address;
            }
            if (!clientAddress && unregId) {
                const { data: unregDoc } = await supabase.from('documents').select('metadata').eq('id', unregId).single();
                clientAddress = unregDoc?.metadata?.address || '';
            }
            profileData = { company_name: doc._companyName || unregEntry?.company_name || 'Cliente Manual', rut: unregEntry?.rut || doc.metadata?.rut || '', address: clientAddress || 'Chile' };
        } else {
            profileData = doc.profiles as { company_name: string; rut: string; address: string };
            if (!profileData) {
                const { data: profile } = await supabase.from('profiles').select('company_name, rut, address').eq('id', doc.user_id).single();
                if (!profile) return;
                profileData = profile;
            }
        }

        if (doc.type === 'pdf' || doc.type === 'report') {
            generateEcoReport({ company_name: profileData.company_name, rut: profileData.rut, address: profileData.address || 'Chile' }, doc.metadata.waste_details, doc.metadata.periodo || 'Reporte Reciclaje', action);
        } else if (doc.type === 'CGM') {
            generateCGM({ company_name: profileData.company_name, rut: profileData.rut, address: profileData.address || 'Chile' }, doc.metadata.waste_details, doc.metadata?.month || 'Mes', doc.metadata?.year || 2024, action, doc.metadata?.cgm_number, doc.metadata?.destinations);
        } else {
            generateCT({ company_name: profileData.company_name, rut: profileData.rut, address: profileData.address || 'Chile' }, doc.metadata.waste_details, toTransportLabel(doc.metadata.cert_number || doc.title), action, doc.metadata.withdrawal_date || doc.created_at?.split('T')[0], doc.metadata?.transporter);
        }
    };

    const handleDeleteDocument = async (doc: AdminDocument) => {
        const ok = await confirm({
            title: 'Eliminar documento',
            message: '¿Estás seguro de que deseas eliminar este documento? Esta acción es irreversible.',
            confirmLabel: 'Sí, eliminar',
            danger: true,
        });
        if (!ok) return;
        try {
            if (isTransportDoc(doc.type) && doc.metadata?.waste_details) {
                const totalWeight = doc.metadata.waste_details.reduce((acc: number, item: any) => acc + (Number(item.quantity) || 0), 0);
                const pointsToRevert = Math.round(totalWeight * 2);
                await supabase.rpc('increment_points', { user_id_param: doc.user_id, amount_param: -pointsToRevert });
                await supabase.from('points_transactions').insert([{ user_id: doc.user_id, amount: -pointsToRevert, reason: `Eliminación de Certificado ${doc.metadata.cert_number || doc.title}` }]);
            }
            const { error } = await supabase.from('documents').delete().eq('id', doc.id);
            if (error) throw error;

            // Sin esto el PDF sigue en el bucket para siempre, sin fila que lo referencie.
            // Solo aplica a las rutas privadas; las URL absolutas son del bucket público antiguo.
            if (doc.content_url && !/^https?:\/\//i.test(doc.content_url)) {
                await supabase.storage.from('scanned-docs').remove([doc.content_url]);
            }

            fetchAdminData();
        } catch (err: any) {
            console.error('Error deleting document:', err);
            toast.error('Error al eliminar: ' + err.message);
        }
    };

    const resetUploadForm = () => {
        setUploadFiles([]);
        setUploadUserIds([]);
        setUploadDate(todayLocalDate());
        setUploadSource('gestor');
        setUploadType('declaration');
        setUploadTicketKg('');
        setUploadTicketDest('relleno_sanitario');
    };

    const handleUploadDocuments = async () => {
        if (uploadFiles.length === 0 || uploadUserIds.length === 0 || !uploadDate) {
            toast.warning('Elige al menos un archivo, una empresa y la fecha del documento.');
            return;
        }

        // Kg del ticket de pesaje: si se escribió algo tiene que ser un número.
        let pesaje: WeighTicket | undefined;
        if (uploadType === WEIGH_TICKET_TYPE && uploadTicketKg.trim() !== '') {
            const kg = parseTicketKg(uploadTicketKg);
            if (kg === null) {
                toast.warning('Los Kg del ticket deben ser un número mayor que cero.');
                return;
            }
            if (uploadFiles.length * uploadUserIds.length > 1) {
                toast.warning('Los Kg son de un solo ticket: sube un archivo a una empresa a la vez.');
                return;
            }
            pesaje = buildWeighTicket(kg, uploadTicketDest);
        }

        const companies = users
            .filter(u => uploadUserIds.includes(u.id))
            .map(u => ({ id: u.id, company_name: u.company_name }));

        // Marcar "todas" es un click. Antes de repartir un documento entre muchas
        // empresas conviene ver el número: un documento privado en la cuenta
        // equivocada no se puede "desenviar".
        if (companies.length > 5) {
            const ok = await confirm({
                title: 'Confirmar carga masiva',
                message: `${uploadFiles.length} archivo(s) × ${companies.length} empresas = ${uploadFiles.length * companies.length} documentos. `
                    + 'Cada empresa verá estos archivos en su cuenta. ¿Continuar?',
                confirmLabel: 'Sí, subir',
            });
            if (!ok) return;
        }

        setLoading(true);
        setUploadProgress({ done: 0, total: uploadFiles.length * companies.length });
        try {
            const result = await bulkUploadDocuments({
                files: uploadFiles,
                companies,
                type: uploadType,
                source: uploadSource,
                documentDate: uploadDate,
                pesaje,
                onProgress: (done, total) => setUploadProgress({ done, total }),
            });

            if (result.failures.length === 0) {
                toast.success(`${result.uploaded} documento(s) subido(s) a ${result.companiesReached} empresa(s).`);
            } else {
                console.error('Fallos en la carga masiva:', result.failures);
                const detalle = result.failures.slice(0, 3).map(f => `${f.company} (${f.file}): ${f.message}`).join(' · ');
                toast.warning(`${result.uploaded} de ${result.total} subidos. Fallaron ${result.failures.length}: ${detalle}`);
            }

            // Si no se subió nada, el modal queda abierto para reintentar sin volver
            // a elegir los archivos. Si algo sí se subió, se cierra: reintentar con
            // la misma selección duplicaría los que ya están.
            if (result.uploaded > 0) {
                setShowUploadModal(false);
                resetUploadForm();
            }
            fetchAdminData();
        } catch (err: any) {
            toast.error('Error al subir los documentos: ' + (err.message || 'Error desconocido'));
        } finally {
            setLoading(false);
            setUploadProgress(null);
        }
    };

    const handleGenerateMonthlyReports = async () => {
        setLoading(true);
        try {
            // Límite superior EXCLUSIVO (primer instante del mes siguiente). Con
            // `new Date(y, m + 1, 0)` se obtenía el último día a las 00:00 y los
            // retiros de ese día quedaban fuera del certificado — pasaba cada mes.
            const { startISO, endExclusiveISO } = monthRange(selectedYearGen, selectedMonthGen);

            const { data: crDocs, error } = await supabase.from('documents').select('*').in('type', TRANSPORTE_TYPES).gte('created_at', startISO).lt('created_at', endExclusiveISO);
            if (error) throw error;
            if (!crDocs || crDocs.length === 0) { toast.warning('No se encontraron Certificados de Transporte (CT) para este período.'); setLoading(false); return; }

            const userIds = Array.from(new Set(crDocs.map(d => d.user_id)));
            const { data: profiles } = await supabase.from('profiles').select('*').in('id', userIds);
            const profileMap = new Map((profiles || []).map(p => [p.id, p]));
            crDocs.forEach(doc => { doc.profiles = profileMap.get(doc.user_id); });

            const userGroups: Record<string, { profile: any; items: any[]; isUnregistered: boolean }> = {};
            crDocs.forEach(doc => {
                const isUnreg = !!doc.metadata?.unregistered_client_id;
                const docClientId = isUnreg ? doc.metadata.unregistered_client_id : doc.user_id;
                if (selectedUser && docClientId !== selectedUser.id) return;
                const uid = docClientId;
                if (!userGroups[uid]) userGroups[uid] = { profile: (selectedUser?.id === uid) ? selectedUser : doc.profiles, items: [], isUnregistered: isUnreg };
                const details = doc.metadata?.waste_details;
                if (details) { if (Array.isArray(details)) userGroups[uid].items.push(...details); else userGroups[uid].items.push(details); }
            });

            const newDocs = [];
            const monthName = new Date(selectedYearGen, selectedMonthGen).toLocaleString('es-CL', { month: 'long' });

            // Fetch current CGM count to assign sequential numbers
            const { count: existingCGMCount } = await supabase.from('documents').select('*', { count: 'exact', head: true }).eq('type', 'CGM');
            const cgmBaseNum = existingCGMCount || 0;
            let cgmIndex = 0;

            // Destinations chosen for this generation (stored in metadata so the PDF
            // reproduces exactly what was selected, regardless of later DB changes).
            const chosenDestinations = cgmDestinations
                .filter(d => selectedDestIds.includes(d.id))
                .map(d => ({ name: d.name, rut: d.rut, resolution: d.resolution }));

            for (const [uid, group] of Object.entries(userGroups)) {
                const isUnregistered = group.isUnregistered || group.profile?.is_unregistered === true;
                const actualUserId = isUnregistered ? (await supabase.auth.getUser()).data.user?.id : uid;
                newDocs.push({
                    user_id: actualUserId,
                    title: `Certificado Gestión Mensual - ${monthName} ${selectedYearGen}`,
                    type: 'CGM',
                    verified: false,
                    // Último día del mes certificado (a mediodía, para que no se corra de
                    // día por zona horaria). Antes quedaba el 15 y el CGM aparecía
                    // emitido a mitad del período que certifica.
                    created_at: new Date(selectedYearGen, selectedMonthGen + 1, 0, 12, 0, 0).toISOString(),
                    metadata: { month: monthName, year: selectedYearGen, waste_details: group.items, generated_by: 'Admin Batch Process', cgm_number: cgmBaseNum + cgmIndex + 1, unregistered_client_id: isUnregistered ? uid : undefined, destinations: chosenDestinations }
                });
                cgmIndex++;
            }

            if (newDocs.length > 0) {
                const { error: insError } = await supabase.from('documents').insert(newDocs);
                if (insError) throw insError;
                toast.success(`Se han generado ${newDocs.length} borradores de certificados mensuales. Revísalos en "Pendientes".`);
            }

            setShowMonthlyGenModal(false);
            fetchAdminData();
        } catch (err: any) {
            console.error(err);
            toast.error(err.message);
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="relative font-sans bg-[#f0f4f0] min-h-dvh text-slate-900 max-w-md md:max-w-3xl lg:max-w-5xl xl:max-w-6xl 2xl:max-w-7xl mx-auto pb-28 md:pb-8 overflow-clip">
            {/* Decorative Background */}
            <div className="absolute top-[-5%] left-[-10%] w-40 h-40 sm:w-[400px] sm:h-[400px] bg-primary/10 rounded-full blur-[100px] animate-pulse pointer-events-none"></div>
            <div className="absolute top-[30%] right-[-20%] w-36 h-36 sm:w-[350px] sm:h-[350px] bg-secondary/20 rounded-full blur-[80px] pointer-events-none"></div>
            <div className="absolute bottom-[20%] left-[-15%] w-36 h-36 sm:w-[380px] sm:h-[380px] bg-primary/10 rounded-full blur-[110px] animate-pulse pointer-events-none"></div>

            {/* Header */}
            <div className="p-6 sticky top-0 z-10 bg-white/70 backdrop-blur-md border-b border-white/40 flex items-center justify-between shadow-sm">
                <div>
                    <h2 className="text-xl font-display font-black text-gray-900">Panel Administrador</h2>
                    <span className="text-[0.625rem] font-bold text-orange-500 bg-orange-100 px-2 py-0.5 rounded-full">v1.6.8 - Pixel Perfect Final v5</span>
                </div>
                <button onClick={fetchAdminData} className="size-10 flex items-center justify-center bg-primary/10 hover:bg-primary/20 rounded-full text-primary border border-primary/20 transition-all">
                    <span className="material-symbols-outlined">refresh</span>
                </button>
            </div>

            <main className="p-4 space-y-8 relative z-10">
                {/* Document Editor (full screen overlay) */}
                {showDocEditor && (
                    <DocumentEditor
                        users={users}
                        onClose={() => setShowDocEditor(false)}
                        onSuccess={() => { fetchAdminData(); setShowDocEditor(false); }}
                    />
                )}

                {/* Modals */}
                <MonthlyGenModal
                    show={showMonthlyGenModal}
                    selectedUser={selectedUser}
                    selectedMonth={selectedMonthGen}
                    onMonthChange={setSelectedMonthGen}
                    selectedYear={selectedYearGen}
                    onYearChange={setSelectedYearGen}
                    onGenerate={handleGenerateMonthlyReports}
                    onClose={() => { setShowMonthlyGenModal(false); setSelectedUser(null); setSelectedDestIds([]); }}
                    destinations={cgmDestinations}
                    selectedDestinationIds={selectedDestIds}
                    onToggleDestination={(id) => setSelectedDestIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])}
                />

                <UploadDocumentModal
                    show={showUploadModal}
                    users={users}
                    selectedIds={uploadUserIds}
                    onToggleUser={(id) => setUploadUserIds(prev =>
                        prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])}
                    onSetMany={(ids, selected) => setUploadUserIds(prev => selected
                        ? Array.from(new Set([...prev, ...ids]))
                        : prev.filter(x => !ids.includes(x)))}
                    uploadDate={uploadDate}
                    onDateChange={setUploadDate}
                    uploadType={uploadType}
                    onTypeChange={setUploadType}
                    uploadSource={uploadSource}
                    onSourceChange={(src) => { setUploadSource(src); setUploadType(src === 'econexo' ? DOC_TYPE.TRANSPORTE : 'declaration'); }}
                    files={uploadFiles}
                    onFilesChange={setUploadFiles}
                    ticketKg={uploadTicketKg}
                    onTicketKgChange={setUploadTicketKg}
                    ticketDestination={uploadTicketDest}
                    onTicketDestinationChange={setUploadTicketDest}
                    loading={loading}
                    progress={uploadProgress}
                    onUpload={handleUploadDocuments}
                    onClose={() => { setShowUploadModal(false); resetUploadForm(); }}
                />

                <GenerateCRModal
                    show={showCRModal}
                    selectedUser={selectedUser}
                    onUserChange={setSelectedUser}
                    withdrawalDate={withdrawalDate}
                    onDateChange={setWithdrawalDate}
                    wasteItems={wasteItems}
                    currentWaste={currentWaste}
                    onCurrentWasteChange={setCurrentWaste}
                    onAddItem={handleAddWasteItem}
                    onRemoveItem={handleRemoveWasteItem}
                    onGenerate={handleGenerateCR}
                    onClose={() => setShowCRModal(false)}
                    transportistas={transportistas}
                    selectedTransportistaId={selectedTransportistaId}
                    onTransportistaChange={setSelectedTransportistaId}
                    gestores={cgmDestinations}
                    gestorId={ctGestorId}
                    onGestorChange={setCtGestorId}
                />

                {/* Quick Actions */}
                <section className="grid grid-cols-2 gap-4">
                    <button onClick={() => setShowDocEditor(true)} className="p-4 bg-white/60 backdrop-blur-2xl hover:bg-white/80 rounded-2xl border border-white/80 shadow-[0_4px_16px_0_rgba(31,38,135,0.05)] flex flex-col items-center gap-2 transition-all group">
                        <div className="size-10 bg-primary/10 rounded-full flex items-center justify-center text-primary border border-primary/20 group-hover:scale-110 transition-transform"><span className="material-symbols-outlined">edit_document</span></div>
                        <span className="text-[0.625rem] font-black uppercase tracking-widest text-gray-900 group-hover:text-primary transition-colors">Crear Doc. Especial</span>
                    </button>
                    <button onClick={() => setShowUploadModal(true)} className="p-4 bg-white/60 backdrop-blur-2xl hover:bg-white/80 rounded-2xl border border-white/80 shadow-[0_4px_16px_0_rgba(31,38,135,0.05)] flex flex-col items-center gap-2 transition-all group">
                        <div className="size-10 bg-blue-50 rounded-full flex items-center justify-center text-blue-500 border border-blue-100 group-hover:scale-110 transition-transform"><span className="material-symbols-outlined">cloud_upload</span></div>
                        <span className="text-[0.625rem] font-black uppercase tracking-widest text-gray-900 group-hover:text-blue-500 transition-colors">Subir Documento</span>
                    </button>
                    <button onClick={() => navigate('/scan')} className="p-4 bg-white/60 backdrop-blur-2xl hover:bg-white/80 rounded-2xl border border-white/80 shadow-[0_4px_16px_0_rgba(31,38,135,0.05)] flex flex-col items-center gap-2 transition-all group">
                        <div className="size-10 bg-primary/10 rounded-full flex items-center justify-center text-primary border border-primary/20 group-hover:scale-110 transition-transform"><span className="material-symbols-outlined">document_scanner</span></div>
                        <span className="text-[0.625rem] font-black uppercase tracking-widest text-gray-900 group-hover:text-primary transition-colors">Escanear Documento</span>
                    </button>
                    <button onClick={() => setShowCommunityManager(true)} className="p-4 bg-white/60 backdrop-blur-2xl hover:bg-white/80 rounded-2xl border border-white/80 shadow-[0_4px_16px_0_rgba(31,38,135,0.05)] flex flex-col items-center gap-2 transition-all group col-span-2">
                        <div className="size-10 bg-green-50 rounded-full flex items-center justify-center text-green-600 border border-green-100 group-hover:scale-110 transition-transform"><span className="material-symbols-outlined">nature_people</span></div>
                        <span className="text-[0.625rem] font-black uppercase tracking-widest text-gray-900 group-hover:text-green-600 transition-colors">Retiros Comunitarios</span>
                    </button>
                    <button onClick={() => setShowFixCerts(true)} className="p-4 bg-white/60 backdrop-blur-2xl hover:bg-white/80 rounded-2xl border border-white/80 shadow-[0_4px_16px_0_rgba(31,38,135,0.05)] flex flex-col items-center gap-2 transition-all group">
                        <div className="size-10 bg-orange-50 rounded-full flex items-center justify-center text-orange-500 border border-orange-100 group-hover:scale-110 transition-transform"><span className="material-symbols-outlined">build</span></div>
                        <span className="text-[0.625rem] font-black uppercase tracking-widest text-gray-900 group-hover:text-orange-500 transition-colors text-center">Corregir Fechas / Direcciones</span>
                    </button>
                    <button onClick={() => setShowDestinationsManager(true)} className="p-4 bg-white/60 backdrop-blur-2xl hover:bg-white/80 rounded-2xl border border-white/80 shadow-[0_4px_16px_0_rgba(31,38,135,0.05)] flex flex-col items-center gap-2 transition-all group">
                        <div className="size-10 bg-teal-50 rounded-full flex items-center justify-center text-teal-600 border border-teal-100 group-hover:scale-110 transition-transform"><span className="material-symbols-outlined">pin_drop</span></div>
                        <span className="text-[0.625rem] font-black uppercase tracking-widest text-gray-900 group-hover:text-teal-600 transition-colors text-center">Destinos CGM</span>
                    </button>
                    <button onClick={() => setShowTransportistasManager(true)} className="p-4 bg-white/60 backdrop-blur-2xl hover:bg-white/80 rounded-2xl border border-white/80 shadow-[0_4px_16px_0_rgba(31,38,135,0.05)] flex flex-col items-center gap-2 transition-all group col-span-2">
                        <div className="size-10 bg-teal-50 rounded-full flex items-center justify-center text-teal-600 border border-teal-100 group-hover:scale-110 transition-transform"><span className="material-symbols-outlined">local_shipping</span></div>
                        <span className="text-[0.625rem] font-black uppercase tracking-widest text-gray-900 group-hover:text-teal-600 transition-colors text-center">Transportistas</span>
                    </button>
                </section>

                {/* Sections */}
                <PendingDocsList
                    docs={pendingDocs}
                    onValidate={validateDoc}
                    onPreview={(doc) => handleViewCertificate(doc, 'preview')}
                    onDelete={handleDeleteDocument}
                />

                <SupportTicketsList
                    tickets={supportTickets}
                    onUpdateStatus={updateTicketStatus}
                />

                <UsersList
                    users={users}
                    onViewClient={(u) => { setClientOverviewUser(u); setShowClientOverview(true); }}
                    onShowUnregistered={() => setShowUnregisteredClients(true)}
                />

                <DocumentsHistory
                    certs={generatedCerts}
                    users={users}
                    adminPath={adminPath}
                    onPathChange={setAdminPath}
                    onViewCert={handleViewCertificate}
                    onDeleteCert={handleDeleteDocument}
                    onOpenCRModal={(u) => { setSelectedUser(u); setWasteItems([]); setShowCRModal(true); }}
                    onOpenMonthlyModal={(u) => { setSelectedUser(u); setShowMonthlyGenModal(true); }}
                />
            </main>

            <div className="absolute bottom-2 right-4 text-[0.625rem] text-gray-400 font-bold z-50">v1.4</div>
            <Navbar />

            {/* Unregistered Clients Modal */}
            {showUnregisteredClients && (
                <UnregisteredClientsManager
                    onClose={() => setShowUnregisteredClients(false)}
                    onGenerateCR={(client: UnregisteredClient) => {
                        setShowUnregisteredClients(false);
                        setSelectedUser({ id: client.id, company_name: client.company_name, rut: client.rut, address: client.address, is_unregistered: true });
                        setWasteItems([]);
                        setShowCRModal(true);
                    }}
                    onGenerateCGM={(client: UnregisteredClient) => {
                        setShowUnregisteredClients(false);
                        setSelectedUser({ id: client.id, company_name: client.company_name, rut: client.rut, address: client.address, is_unregistered: true });
                        setShowMonthlyGenModal(true);
                    }}
                />
            )}

            {/* CGM Destinations Manager */}
            {showDestinationsManager && (
                <CgmDestinationsManager
                    onClose={() => { setShowDestinationsManager(false); fetchCgmDestinations(); }}
                />
            )}

            {/* Transportistas Manager */}
            {showTransportistasManager && (
                <TransportistasManager
                    onClose={() => { setShowTransportistasManager(false); loadTransportistas(); }}
                />
            )}

            {/* Client Overview Modal */}
            {showClientOverview && clientOverviewUser && (
                <ClientOverviewModal
                    user={clientOverviewUser}
                    onClose={() => { setShowClientOverview(false); setClientOverviewUser(null); fetchAdminData(); }}
                    onGenerateCR={() => { setSelectedUser(clientOverviewUser); setWasteItems([]); setShowCRModal(true); }}
                    onGenerateCGM={() => { setSelectedUser(clientOverviewUser); setShowMonthlyGenModal(true); }}
                />
            )}

            {/* Fix Certificates Tool */}
            {showFixCerts && (
                <FixCertificatesModal
                    onClose={() => setShowFixCerts(false)}
                    onDataFixed={fetchAdminData}
                />
            )}

            {/* Community Withdrawals Manager */}
            {showCommunityManager && (
                <CommunityWithdrawalsManager
                    onClose={() => setShowCommunityManager(false)}
                />
            )}
        </div>
    );
};

export default Admin;
