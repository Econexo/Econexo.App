-- Corrige la fecha de los CGM ya emitidos: del día 15 al último día del mes
-- que certifican (a mediodía, hora de Chile).
--
-- Hasta diciembre de 2026 el CGM se guardaba con fecha 15 del mes certificado
-- y aparecía "emitido" a mitad del período. La app ya los crea con el último
-- día del mes; este script arregla los anteriores.
--
-- Cómo usarlo: Supabase → SQL Editor → pegar todo → Run. Se puede correr más
-- de una vez: solo toca los CGM cuya fecha no es ya la de fin de mes.
--
-- El trigger documents_guard_certificates solo deja modificar certificados a
-- un administrador con sesión; el SQL Editor no tiene sesión, así que el
-- trigger se apaga durante el UPDATE y se vuelve a encender en la misma
-- transacción. Si algo falla, no se aplica nada.

BEGIN;

-- 1 · Vista previa: qué CGM se van a mover y a qué fecha.
WITH cgm AS (
  SELECT
    id,
    title,
    created_at,
    make_timestamptz(
      (metadata->>'year')::int,
      array_position(
        ARRAY['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'],
        lower(trim(metadata->>'month'))
      ),
      1, 12, 0, 0, 'America/Santiago'
    ) + interval '1 month' - interval '1 day' AS fin_de_mes
  FROM public.documents
  WHERE type = 'CGM'
    AND metadata->>'year' ~ '^\d{4}$'
    AND lower(trim(metadata->>'month')) IN
      ('enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre')
)
SELECT id, title, created_at AS fecha_actual, fin_de_mes AS fecha_nueva
FROM cgm
WHERE created_at <> fin_de_mes
ORDER BY fin_de_mes;

-- 2 · Corrección.
ALTER TABLE public.documents DISABLE TRIGGER documents_guard_certificates;

UPDATE public.documents d
SET created_at = make_timestamptz(
      (d.metadata->>'year')::int,
      array_position(
        ARRAY['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'],
        lower(trim(d.metadata->>'month'))
      ),
      1, 12, 0, 0, 'America/Santiago'
    ) + interval '1 month' - interval '1 day'
WHERE d.type = 'CGM'
  AND d.metadata->>'year' ~ '^\d{4}$'
  AND lower(trim(d.metadata->>'month')) IN
    ('enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre')
  AND d.created_at <> make_timestamptz(
      (d.metadata->>'year')::int,
      array_position(
        ARRAY['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'],
        lower(trim(d.metadata->>'month'))
      ),
      1, 12, 0, 0, 'America/Santiago'
    ) + interval '1 month' - interval '1 day';

ALTER TABLE public.documents ENABLE TRIGGER documents_guard_certificates;

COMMIT;

-- 3 · Resultado: los CGM más recientes con su fecha ya corregida.
SELECT title, created_at AT TIME ZONE 'America/Santiago' AS fecha_chile
FROM public.documents
WHERE type = 'CGM'
ORDER BY created_at DESC
LIMIT 20;
