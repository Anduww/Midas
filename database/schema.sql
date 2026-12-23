-- Estructura de la base dashboard_db
-- Ejecutar sobre dashboard_db (pgAdmin Query Tool o psql -f). Se puede repetir sin daño.
-- Antes cargar la réplica de PRISMA en el esquema "prisma" (ver export_bd_prisma_postgres.sql).

CREATE TABLE IF NOT EXISTS public.usuarios (
    id SERIAL PRIMARY KEY,
    nombre VARCHAR(100) NOT NULL,
    email VARCHAR(150) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    rol VARCHAR(20) NOT NULL DEFAULT 'usuario',
    activo BOOLEAN DEFAULT TRUE,
    desactivado BOOLEAN NOT NULL DEFAULT FALSE,
    creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE public.usuarios
    ADD COLUMN IF NOT EXISTS desactivado BOOLEAN NOT NULL DEFAULT FALSE;

-- Roles: admin_super (todo), admin (agrega), usuario (solo consulta)
ALTER TABLE public.usuarios DROP CONSTRAINT IF EXISTS usuarios_rol_check;
ALTER TABLE public.usuarios
    ADD CONSTRAINT usuarios_rol_check CHECK (rol IN ('admin_super', 'admin', 'usuario'));

-- Variables (con país opcional; sale de prisma.pais)
CREATE TABLE IF NOT EXISTS public.variables (
    id SERIAL PRIMARY KEY,
    nombre VARCHAR(100) NOT NULL,
    valor NUMERIC(18,4) NOT NULL,
    pais_codigo VARCHAR(5),
    habilitada BOOLEAN NOT NULL DEFAULT TRUE,
    creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    editado_en TIMESTAMP,
    habilitada_en TIMESTAMP,
    creado_por INTEGER,
    modificado_por INTEGER
);
-- Mismo nombre solo una vez por país (y una vez en "Global")
CREATE UNIQUE INDEX IF NOT EXISTS uq_variables_nombre_pais
    ON public.variables (lower(nombre), COALESCE(pais_codigo, ''));

-- Métricas (ecuaciones)
CREATE TABLE IF NOT EXISTS public.grupo_metrica_global (
    id SERIAL PRIMARY KEY,
    nombre VARCHAR(100) NOT NULL,
    descripcion VARCHAR(500),
    creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    editado_en TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS grupo_metrica_global_nombre_uq
    ON public.grupo_metrica_global (lower(nombre));

CREATE TABLE IF NOT EXISTS public.metrica (
    id SERIAL PRIMARY KEY,
    nombre VARCHAR(100) NOT NULL UNIQUE,
    ecuacion VARCHAR(500) NOT NULL,
    descripcion VARCHAR(500),
    tipo_resultado VARCHAR(10) NOT NULL DEFAULT 'unica'
        CHECK (tipo_resultado IN ('global', 'unica')),
    capa SMALLINT NOT NULL DEFAULT 2 CHECK (capa BETWEEN 2 AND 4),
    grupo_global_id INTEGER,
    habilitada BOOLEAN NOT NULL DEFAULT TRUE,
    creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    editado_en TIMESTAMP,
    habilitada_en TIMESTAMP,
    creado_por INTEGER,
    modificado_por INTEGER
);
ALTER TABLE public.metrica
    ADD COLUMN IF NOT EXISTS proyecto_id INTEGER,
    ADD COLUMN IF NOT EXISTS tipo_resultado VARCHAR(10),
    ADD COLUMN IF NOT EXISTS capa SMALLINT,
    ADD COLUMN IF NOT EXISTS grupo_global_id INTEGER;
UPDATE public.metrica SET capa = 3 WHERE capa IS NULL;
-- El nivel "por ejecución" (1) ya no existe: pasa a "por iniciativa" (2)
UPDATE public.metrica SET capa = 2 WHERE capa = 1;
ALTER TABLE public.metrica
    ALTER COLUMN capa SET DEFAULT 2,
    ALTER COLUMN capa SET NOT NULL;
UPDATE public.metrica m
SET tipo_resultado = CASE WHEN EXISTS (
    SELECT 1
    FROM public.metrica otra
    WHERE lower(otra.nombre) = lower(m.nombre)
      AND COALESCE(otra.proyecto_id, 0) <> COALESCE(m.proyecto_id, 0)
) THEN 'global' ELSE 'unica' END
WHERE m.tipo_resultado IS NULL;
ALTER TABLE public.metrica
    ALTER COLUMN tipo_resultado SET DEFAULT 'unica',
    ALTER COLUMN tipo_resultado SET NOT NULL;
ALTER TABLE public.metrica DROP CONSTRAINT IF EXISTS metrica_tipo_resultado_check;
ALTER TABLE public.metrica
    ADD CONSTRAINT metrica_tipo_resultado_check
    CHECK (tipo_resultado IN ('global', 'unica'));
ALTER TABLE public.metrica DROP CONSTRAINT IF EXISTS metrica_capa_check;
ALTER TABLE public.metrica
    ADD CONSTRAINT metrica_capa_check CHECK (capa BETWEEN 2 AND 4);

-- Detalle anual: lo que generó cada grupo en cada mes cerrado (en dólares); lo guardado no se recalcula
CREATE TABLE IF NOT EXISTS public.detalle_anual_mes (
    mes DATE NOT NULL,
    grupo_id INTEGER NOT NULL,
    grupo_nombre VARCHAR(100) NOT NULL,
    valor NUMERIC(24,6),
    metricas INTEGER NOT NULL DEFAULT 0,
    cerrado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (mes, grupo_id)
);

-- Tipo de cambio vigente desde el dólar (el último leído de la API o corregido a mano)
CREATE TABLE IF NOT EXISTS public.tipo_cambio (
    moneda VARCHAR(3) PRIMARY KEY,
    tasa NUMERIC(18,6) NOT NULL CHECK (tasa > 0),
    actualizado_en TIMESTAMP NOT NULL DEFAULT NOW(),
    actualizado_por INTEGER
);
INSERT INTO public.tipo_cambio (moneda, tasa) VALUES
    ('USD', 1), ('ARS', 1450), ('BRL', 5.4), ('CAD', 1.4), ('CLP', 940), ('COP', 3900),
    ('CRC', 505), ('GTQ', 7.67), ('MXN', 18.5), ('PEN', 3.4), ('UYU', 40)
ON CONFLICT (moneda) DO NOTHING;

-- Tipo de cambio de cada mes: lo guarda la lectura automática del día 1 (fuente api) o un administrador (manual)
CREATE TABLE IF NOT EXISTS public.tipo_cambio_mes (
    mes             DATE NOT NULL,
    moneda          VARCHAR(3) NOT NULL,
    tasa            NUMERIC(18,6) NOT NULL CHECK (tasa > 0),
    fuente          VARCHAR(10) NOT NULL CHECK (fuente IN ('api', 'manual')),
    fecha_fuente    TIMESTAMPTZ,
    guardado_en     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    actualizado_por INTEGER,
    PRIMARY KEY (mes, moneda)
);
INSERT INTO public.grupo_metrica_global (nombre, descripcion)
    SELECT DISTINCT ON (lower(trim(nombre))) trim(nombre), NULLIF(trim(descripcion), '')
    FROM public.metrica
    WHERE tipo_resultado = 'global' AND trim(nombre) <> ''
    ORDER BY lower(trim(nombre)), id
    ON CONFLICT DO NOTHING;
UPDATE public.metrica m
SET grupo_global_id = g.id
FROM public.grupo_metrica_global g
WHERE m.tipo_resultado = 'global'
  AND m.grupo_global_id IS NULL
  AND lower(trim(m.nombre)) = lower(g.nombre);
UPDATE public.metrica SET grupo_global_id = NULL WHERE tipo_resultado = 'unica';
CREATE INDEX IF NOT EXISTS metrica_grupo_global_idx
    ON public.metrica (grupo_global_id) WHERE tipo_resultado = 'global';

-- Historial de cambios de métricas (sin FK a metrica: debe sobrevivir al borrado)
CREATE TABLE IF NOT EXISTS public.metrica_historica (
    id SERIAL PRIMARY KEY,
    metrica_id INTEGER NOT NULL,
    nombre VARCHAR(100) NOT NULL,
    ecuacion VARCHAR(500) NOT NULL,
    descripcion VARCHAR(500),
    habilitada BOOLEAN NOT NULL,
    accion VARCHAR(20) NOT NULL,
    cambiado_por INTEGER,
    cambiado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);


-- ===== Permisos de cada rol (Usuarios > Roles y permisos; el backend también las crea al arrancar) =====
-- Un rol sin fila en rol_configurado usa los permisos por defecto de backend/permisos.js.
-- admin_super siempre tiene todos los permisos y no se guarda aquí.
CREATE TABLE IF NOT EXISTS public.rol_permiso (
    rol VARCHAR(20) NOT NULL,
    permiso VARCHAR(40) NOT NULL,
    PRIMARY KEY (rol, permiso)
);

CREATE TABLE IF NOT EXISTS public.rol_configurado (
    rol VARCHAR(20) PRIMARY KEY,
    actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    actualizado_por INTEGER
);

-- ===== Auditoría (sin llaves foráneas; el backend también la crea sola al arrancar) =====
CREATE TABLE IF NOT EXISTS public.auditoria (
    id             SERIAL PRIMARY KEY,
    usuario_id     INTEGER,
    usuario_nombre VARCHAR(100),
    rol            VARCHAR(20),
    accion         VARCHAR(40) NOT NULL,
    entidad        VARCHAR(40),
    detalle        TEXT,
    ip             VARCHAR(60),
    creado_en      TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS auditoria_creado_idx ON public.auditoria (creado_en DESC);

CREATE TABLE IF NOT EXISTS public.logs_sistema (
    id             SERIAL PRIMARY KEY,
    nivel          VARCHAR(10) NOT NULL DEFAULT 'info',
    origen         VARCHAR(60),
    accion         VARCHAR(80),
    mensaje        TEXT NOT NULL,
    detalle        TEXT,
    usuario_id     INTEGER,
    usuario_nombre VARCHAR(100),
    rol            VARCHAR(20),
    ip             VARCHAR(60),
    creado_en      TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS logs_sistema_creado_idx ON public.logs_sistema (creado_en DESC);
CREATE INDEX IF NOT EXISTS logs_sistema_nivel_idx ON public.logs_sistema (nivel);

-- ===== Datos leídos de la API de PRISMA (el backend también las crea al arrancar) =====
CREATE TABLE IF NOT EXISTS public.prisma_iniciativa (
    codigo               VARCHAR(40) PRIMARY KEY,
    nombre               TEXT,
    estado               VARCHAR(50),
    nivel                VARCHAR(20),
    pais                 VARCHAR(20),
    torre                VARCHAR(40),
    cliente              VARCHAR(40),
    tipo                 TEXT,
    categoria            TEXT,
    fecha_implementacion DATE,
    fecha_entrada        TIMESTAMPTZ,
    ultima_modificacion  VARCHAR(40),
    detalle              JSONB,
    detalle_modificacion VARCHAR(40),
    detalle_leido_en     TIMESTAMPTZ,
    fuera_de_alcance_en  TIMESTAMPTZ,
    motivo_salida        VARCHAR(40),
    creado_en            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    visto_en             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE SEQUENCE IF NOT EXISTS public.prisma_proyecto_id_seq AS INTEGER START 1000000;
ALTER TABLE public.prisma_iniciativa
    ADD COLUMN IF NOT EXISTS proyecto_id INTEGER NOT NULL DEFAULT nextval('public.prisma_proyecto_id_seq');
CREATE UNIQUE INDEX IF NOT EXISTS prisma_iniciativa_proyecto_uq ON public.prisma_iniciativa (proyecto_id);
CREATE TABLE IF NOT EXISTS public.prisma_medicion (
    id            SERIAL PRIMARY KEY,
    codigo        VARCHAR(40) NOT NULL,
    periodo_desde DATE NOT NULL,
    periodo_hasta DATE NOT NULL,
    estado_hh     VARCHAR(20),
    hh_reales     NUMERIC(18,4),
    datos         JSONB NOT NULL,
    leido_en      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    no_vigente_en TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS prisma_medicion_vigente_uq
    ON public.prisma_medicion (codigo, periodo_desde, periodo_hasta) WHERE no_vigente_en IS NULL;
CREATE TABLE IF NOT EXISTS public.prisma_ejecucion (
    id               BIGSERIAL PRIMARY KEY,
    codigo           VARCHAR(40) NOT NULL,
    dia              DATE NOT NULL,
    fecha_ejecucion  TIMESTAMPTZ,
    fecha_recepcion  TIMESTAMPTZ,
    tiempo_ejecucion DOUBLE PRECISION,
    estatus          VARCHAR(20),
    cantidad         NUMERIC(18,4),
    detalle          JSONB
);
CREATE INDEX IF NOT EXISTS prisma_ejecucion_codigo_dia_idx ON public.prisma_ejecucion (codigo, dia);
CREATE TABLE IF NOT EXISTS public.prisma_ejecucion_lote (
    codigo   VARCHAR(40) NOT NULL,
    dia      DATE NOT NULL,
    estado   VARCHAR(10) NOT NULL CHECK (estado IN ('COMPLETO', 'DEPURADO')),
    filas    INTEGER,
    leido_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (codigo, dia)
);
-- Resultado guardado de cada mes cerrado: el detalle de ejecuciones se conserva un mes y, al cerrar el mes,
-- se resume aquí y se borra de prisma_ejecucion.
CREATE TABLE IF NOT EXISTS public.prisma_ejecucion_cierre (
    codigo           VARCHAR(40) NOT NULL,
    mes              DATE NOT NULL,
    total            INTEGER NOT NULL DEFAULT 0,
    exitosas         INTEGER NOT NULL DEFAULT 0,
    fallidas         INTEGER NOT NULL DEFAULT 0,
    parciales        INTEGER NOT NULL DEFAULT 0,
    canceladas       INTEGER NOT NULL DEFAULT 0,
    timeout          INTEGER NOT NULL DEFAULT 0,
    cantidad         NUMERIC(18,4),
    duracion_total   DOUBLE PRECISION,
    ultima_ejecucion TIMESTAMPTZ,
    dias_leidos      INTEGER NOT NULL DEFAULT 0,
    cerrado_en       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (codigo, mes)
);
CREATE TABLE IF NOT EXISTS public.prisma_sincronizacion (
    id            SERIAL PRIMARY KEY,
    inicio        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    fin           TIMESTAMPTZ,
    estado        VARCHAR(15) NOT NULL DEFAULT 'en_curso',
    error_codigo  VARCHAR(100),
    error_mensaje VARCHAR(500),
    resumen       JSONB
);
