// Aviso de versión nueva.
//
// Una pestaña abierta, o la app instalada en el teléfono, sigue corriendo el
// código con que se cargó hasta que se recarga, aunque ya se haya publicado
// otra versión. Pasó con el CGM: se corrigió para que quedara con fecha de fin
// de mes, pero una pestaña abierta desde antes lo siguió emitiendo con fecha 15.
//
// Al volver a la app y cada 10 minutos se pide index.html sin caché y se compara
// el script principal (Vite le pone un hash distinto en cada build). Si cambió,
// se ofrece recargar. No recarga solo: podría haber un formulario a medias.

import React, { useEffect, useState } from 'react';
import { mainScriptOf } from '../utils/appVersion';

const CHECK_EVERY_MS = 10 * 60 * 1000;


const UpdateBanner: React.FC = () => {
    const [outdated, setOutdated] = useState(false);

    useEffect(() => {
        // En desarrollo no hay build con hash: Vite recarga solo.
        if (import.meta.env.DEV) return;
        const current = mainScriptOf(document.documentElement.outerHTML);
        if (!current) return;

        let stopped = false;
        const check = async () => {
            if (stopped || document.visibilityState !== 'visible') return;
            try {
                const res = await fetch(`/index.html?v=${Date.now()}`, { cache: 'no-store' });
                if (!res.ok) return;
                const latest = mainScriptOf(await res.text());
                if (latest && latest !== current) setOutdated(true);
            } catch {
                // Sin conexión: se vuelve a intentar en la próxima.
            }
        };

        const timer = window.setInterval(check, CHECK_EVERY_MS);
        document.addEventListener('visibilitychange', check);
        window.addEventListener('focus', check);
        check();
        return () => {
            stopped = true;
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', check);
            window.removeEventListener('focus', check);
        };
    }, []);

    if (!outdated) return null;

    return (
        <div
            role="status"
            className="fixed left-1/2 -translate-x-1/2 bottom-28 md:bottom-6 z-[80] w-[calc(100%-2rem)] max-w-md flex items-center gap-3 rounded-2xl bg-slate-900 text-white px-4 py-3 shadow-2xl"
        >
            <span className="material-symbols-outlined text-secondary shrink-0">system_update</span>
            <p className="flex-1 min-w-0 text-sm font-bold leading-snug">
                Hay una versión nueva de EcoNexo.
            </p>
            <button
                onClick={() => window.location.reload()}
                className="shrink-0 h-9 px-4 rounded-xl bg-primary text-white text-xs font-black uppercase tracking-wider"
            >
                Actualizar
            </button>
        </div>
    );
};

export default UpdateBanner;
