require("dotenv").config();

const express = require("express");
const cors = require("cors");
const sesion = require("./sesion");
const { crearBloqueoLogin, textoEspera } = require("./bloqueoLogin");
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { escribirRegistro } = require("./archivoLogs");
const rateLimit = require("express-rate-limit");
const { crearSincronizacionPrisma, prepararTablasPrisma, diaPrisma, primerDiaMes } = require("./prismaSync");
const { consultarFuenteApiPrisma, fuenteNoDisponible, minutosManualPorCaso } = require("./prismaVariables");
const { ErrorEcuacion, ErrorSinDato, construirContexto, evaluar } = require("./ecuaciones");
const { crearProyectosPrisma, idsDeLaCopia, horasMensuales } = require("./prismaProyectos");
const detalleAnual = require("./detalleAnual");
const { NIVELES, capaGlobal, capaIniciativa, valoresPorIniciativa, categoriaDe, enMoneda } = require("./capas");
const { crearTiposCambio, crearRelojApi, prepararTablaTiposCambioMes, mesDe } = require("./tiposCambio");
const { crearInformes } = require("./informes");
const { ROLES, INFO_ROLES, CATALOGO, prepararTablaPermisos, crearPermisos } = require("./permisos");

// ---------- CONFIGURACIÓN OBLIGATORIA ----------
// Si falta algo en el .env, el servidor avisa y no arranca

// La sesión dura 4 horas; JWT_EXPIRES solo la cambia si hace falta
const DURACION_SESION = process.env.JWT_EXPIRES || "4h";

const VARIABLES_OBLIGATORIAS = [
    "DB_USER", "DB_HOST", "DB_NAME", "DB_PASSWORD", "DB_PORT",
    "JWT_SECRET"
];

const faltantes = VARIABLES_OBLIGATORIAS.filter(nombre => !process.env[nombre]);
if (faltantes.length > 0) {
    console.error("Faltan variables en el .env: " + faltantes.join(", "));
    process.exit(1);
}
if (process.env.JWT_SECRET.length < 32) {
    console.error("JWT_SECRET es muy corto: usa al menos 32 caracteres.");
    process.exit(1);
}

const app = express();
const TIEMPO_CACHE_RESUMEN_MS = 30000;
let cacheResumenDashboard = null;
let cacheHorasAhorradasAcumuladas = null;

// Con TRUST_PROXY (proxy inverso con HTTPS) Express cree en X-Forwarded-Proto y la cookie sale con Secure
if (process.env.TRUST_PROXY) app.set("trust proxy", /^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY);
// Solo los orígenes de CORS_ORIGENES (el Live Server del desarrollo, por defecto) pueden usar la cookie de sesión;
// el resto sigue con CORS abierto, sin credenciales (clientes que usan "Authorization: Bearer")
const ORIGENES_CON_COOKIE = sesion.origenesConCredenciales();
app.use(cors((req, callback) => callback(null, ORIGENES_CON_COOKIE.includes(req.headers.origin)
    ? { origin: req.headers.origin, credentials: true } : { origin: "*" })));
app.use(express.json());

// El frontend también se sirve desde aquí: en el servidor basta un solo puerto (http://servidor:3000/auth/login.html)
const CARPETA_FRONTEND = require("path").join(__dirname, "..", "frontend");
app.get("/health", (req, res) => res.json({ ok: true })); // lo consulta el aviso de conexión del frontend
// Conexión que se queda abierta: cuando el servidor se apaga, el navegador lo nota al instante (sin esperar un chequeo)
app.get("/health/vivo", (req, res) => {
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.write("retry: 1000\n\n");
    const latido = setInterval(() => res.write(": latido\n\n"), 15000);
    req.on("close", () => clearInterval(latido));
});
// Al apagar el contenedor (docker stop) se cierra de inmediato: sin esto, Node como proceso 1 espera 10 s
for (const senal of ["SIGTERM", "SIGINT"]) process.on(senal, () => process.exit(0));
app.get("/", (req, res) => res.redirect("/auth/login.html"));
app.use(express.static(CARPETA_FRONTEND, { index: false }));

// Registro de cada petición en consola: "GET /variables -> 200 (0.02s)"
app.use((req, res, next) => {
    const inicio = Date.now();
    res.on("finish", () => {
        if (/\.(js|css|png|jpg|ico|svg|map)$/i.test(req.path)) return; // sin ruido de archivos
        const hora = new Date().toLocaleTimeString("es-CO");
        const segundos = ((Date.now() - inicio) / 1000).toFixed(2);
        console.log("[" + hora + "] " + req.method + " " + req.path + " -> " + res.statusCode + " (" + segundos + "s)");
    });

    next();
});

// ---------- AUDITORÍA ----------
// Tabla sin llaves foráneas: guarda el nombre tal cual estaba al momento de la acción
async function prepararAuditoria() {
    await pool.query(
        `CREATE TABLE IF NOT EXISTS public.auditoria (
            id             SERIAL PRIMARY KEY,
            usuario_id     INTEGER,
            usuario_nombre VARCHAR(100),
            rol            VARCHAR(20),
            accion         VARCHAR(40) NOT NULL,
            entidad        VARCHAR(40),
            detalle        TEXT,
            ip             VARCHAR(60),
            creado_en      TIMESTAMP NOT NULL DEFAULT NOW()
        )`
    );
    await pool.query("CREATE INDEX IF NOT EXISTS auditoria_creado_idx ON public.auditoria (creado_en DESC)");
}

async function auditar(u, accion, entidad, detalle, ip) {
    try {
        const repetida = await pool.query(
            `SELECT EXISTS (
                SELECT 1 FROM public.auditoria
                WHERE usuario_id IS NOT DISTINCT FROM $1
                  AND accion = $2
                  AND entidad IS NOT DISTINCT FROM $3
                  AND detalle IS NOT DISTINCT FROM $4
                  AND ip IS NOT DISTINCT FROM $5
                  AND creado_en >= NOW() - INTERVAL '10 seconds'
            ) AS repetida`,
            [u ? u.id : null, accion, entidad || null, detalle || null, ip || null]
        );
        if (repetida.rows[0].repetida) return;

        await pool.query(
            `INSERT INTO public.auditoria (usuario_id, usuario_nombre, rol, accion, entidad, detalle, ip)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [u ? u.id : null, u ? u.nombre : null, u ? u.rol : null, accion, entidad || null, detalle || null, ip || null]
        );
        escribirRegistro("auditoria", { usuario_id: u ? u.id : null, usuario: u ? u.nombre : null, rol: u ? u.rol : null,
            accion, entidad: entidad || null, detalle: detalle || null, ip: ip || null });
    } catch (error) {
        console.error("No se pudo registrar auditoría:", error.message); // nunca rompe la petición
    }
}

async function prepararLogsSistema() {
    await pool.query(
        `CREATE TABLE IF NOT EXISTS public.logs_sistema (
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
        )`
    );
    await pool.query("CREATE INDEX IF NOT EXISTS logs_sistema_creado_idx ON public.logs_sistema (creado_en DESC)");
    await pool.query("CREATE INDEX IF NOT EXISTS logs_sistema_nivel_idx ON public.logs_sistema (nivel)");
}

async function registrarLogSistema({ nivel = "info", origen = null, accion = null, mensaje, detalle = null, usuario = null, ip = null }) {
    try {
        const repetido = await pool.query(
            `SELECT EXISTS (
                SELECT 1 FROM public.logs_sistema
                WHERE nivel = $1
                  AND origen IS NOT DISTINCT FROM $2
                  AND accion IS NOT DISTINCT FROM $3
                  AND mensaje = $4
                  AND usuario_id IS NOT DISTINCT FROM $5
                  AND ip IS NOT DISTINCT FROM $6
                  AND creado_en >= NOW() - INTERVAL '5 seconds'
            ) AS repetido`,
            [nivel, origen, accion, mensaje, usuario ? usuario.id : null, ip || null]
        );
        if (repetido.rows[0].repetido) return;

        await pool.query(
            `INSERT INTO public.logs_sistema (nivel, origen, accion, mensaje, detalle, usuario_id, usuario_nombre, rol, ip)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [
                nivel,
                origen,
                accion,
                String(mensaje || "").slice(0, 500),
                detalle ? String(detalle).slice(0, 4000) : null,
                usuario ? usuario.id : null,
                usuario ? usuario.nombre : null,
                usuario ? usuario.rol : null,
                ip || null
            ]
        );
        escribirRegistro("sistema", { nivel, origen, accion, mensaje: String(mensaje || "").slice(0, 500),
            detalle: detalle ? String(detalle).slice(0, 4000) : null, usuario_id: usuario ? usuario.id : null,
            usuario: usuario ? usuario.nombre : null, rol: usuario ? usuario.rol : null, ip: ip || null });
    } catch (error) {
        console.error("No se pudo registrar log del sistema:", error.message);
    }
}

// Toda acción que modifica datos (POST/PUT/PATCH/DELETE) y sale bien queda registrada
app.use((req, res, next) => {
    res.on("finish", () => {
        const ruta = req.path || "";
        const partes = ruta.split("/").filter(Boolean); // ["variables","5","desactivar"]
        const entidad = partes[0] || "sistema";
        const nombre = req.body && typeof req.body.nombre === "string" ? ' "' + req.body.nombre.slice(0, 80) + '"' : "";

        if (res.statusCode >= 400) {
            const nivel = res.statusCode >= 500 ? "error" : "warn";
            const accionLog = req.method + " " + ruta;
            const mensajeError = res.locals.mensajeLogSistema || (res.statusCode >= 500
                ? "Error del servidor en una solicitud"
                : "Solicitud rechazada o con error");
            registrarLogSistema({
                nivel,
                origen: entidad,
                accion: accionLog,
                mensaje: mensajeError,
                detalle: "Estado HTTP " + res.statusCode + nombre,
                usuario: req.user || null,
                ip: req.ip
            });
            return;
        }

        if (req.method === "GET" || !req.user) return;
        cacheResumenDashboard = null;
        cacheHorasAhorradasAcumuladas = null;
        if (entidad === "roles") return; // la ruta de permisos deja su propio registro, con el detalle de los cambios
        let accion = { POST: "crear", PUT: "editar", DELETE: "eliminar" }[req.method] || "modificar";
        if (req.method === "PATCH" && partes[2]) accion = partes[2]; // activar / desactivar
        if (partes[0] === "calculos" && partes[2] === "enviar") accion = "enviar";
        if (partes[0] === "calculos" && partes[2] === "previsualizar") accion = "previsualizar";
        auditar(req.user, accion, entidad, req.method + " " + req.path + nombre, req.ip);
        if (["variables", "calculos", "usuarios", "perfil", "registro"].includes(entidad)) {
            const mensajesPorEntidad = {
                variables: {
                    crear: "Variable creada",
                    editar: "Variable actualizada",
                    eliminar: "Variable eliminada",
                    activar: "Variable activada",
                    desactivar: "Variable desactivada"
                },
                calculos: {
                    crear: "Consulta/métrica creada",
                    editar: "Consulta/métrica actualizada",
                    eliminar: "Borrador de métrica eliminado",
                    activar: "Métrica activada",
                    desactivar: "Métrica desactivada",
                    enviar: "Métrica enviada/activada",
                    previsualizar: "Consulta/métrica previsualizada"
                },
                usuarios: {
                    crear: "Usuario creado",
                    editar: "Usuario actualizado",
                    eliminar: "Usuario eliminado",
                    activar: "Usuario activado",
                    desactivar: "Usuario desactivado"
                },
                perfil: {
                    editar: "Perfil actualizado",
                    modificar: "Perfil actualizado"
                },
                registro: {
                    crear: "Solicitud de registro recibida"
                }
            };
            const mensajeEspecifico = (mensajesPorEntidad[entidad] && mensajesPorEntidad[entidad][accion])
                || "Acción realizada correctamente";
            const detalleLog = "Acción: " + accion + " | Entidad: " + entidad + (nombre ? " | Nombre:" + nombre : "") + " | Ruta: " + req.method + " " + ruta;
            registrarLogSistema({
                nivel: "info",
                origen: entidad,
                accion: req.method + " " + ruta,
                mensaje: mensajeEspecifico,
                detalle: detalleLog,
                usuario: req.user,
                ip: req.ip
            });
        }
    });
    next();
});

const pool = new Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: process.env.DB_PORT,
    // Mantiene las conexiones abiertas 5 min: reabrir una cuesta 300-1000 ms en cada consulta
    idleTimeoutMillis: 300000,
});

// Conexión a PRISMA (solo lectura). Si en el .env no hay PRISMA_DB_*, se usa la copia
// que está dentro de esta misma base (esquema "prisma"). Si hay, se lee la base real de PRISMA.
const ESQUEMA_PRISMA = process.env.PRISMA_DB_SCHEMA || "prisma";
const prismaPool = new Pool({
    user: process.env.PRISMA_DB_USER || process.env.DB_USER,
    host: process.env.PRISMA_DB_HOST || process.env.DB_HOST,
    database: process.env.PRISMA_DB_NAME || process.env.DB_NAME,
    password: process.env.PRISMA_DB_PASSWORD || process.env.DB_PASSWORD,
    port: process.env.PRISMA_DB_PORT || process.env.DB_PORT,
    // Esquema donde están las tablas de PRISMA: "prisma" en la copia, "public" en la base real
    options: "-c search_path=" + ESQUEMA_PRISMA + " -c default_transaction_read_only=on",
    idleTimeoutMillis: 300000
});
const PRISMA_REAL = Boolean(process.env.PRISMA_DB_NAME);

// Si la base se reinicia o corta una conexión ociosa, el pool avisa con un evento "error"; sin escucharlo,
// Node cierra el proceso. Se registra y el pool abre una conexión nueva en la siguiente consulta.
for (const [nombre, conexiones] of [["MIDAS", pool], ["PRISMA", prismaPool]]) {
    conexiones.on("error", error => console.error("Conexión " + nombre + " a la base cortada (se reabre sola):", error.message));
}

const proyectosPrisma = crearProyectosPrisma({ pool, prismaPool });

// Única fuente de variables de PRISMA: lo leído de su API (tablas prisma_*)
async function consultarVariablesPrismaPorProyecto(proyectosIds, periodo = null) {
    const ids = [...new Set((proyectosIds || []).filter(Number.isInteger))];
    let fuenteApi = new Map();
    if (ids.length) {
        try {
            fuenteApi = await consultarFuenteApiPrisma({ pool, prismaPool, ids, periodo });
        } catch (error) {
            console.error("No se pudo cargar la fuente de la API de PRISMA:", error.message);
        }
    }
    return new Map(ids.map(id => [id, {
        proyecto_id: id,
        fuentes: [fuenteApi.get(id) || fuenteNoDisponible("No se pudieron consultar los datos de la API de PRISMA.")]
    }]));
}

function aplanarVariablesPrisma(catalogoProyecto) {
    if (!catalogoProyecto) return [];
    return (catalogoProyecto.fuentes || []).flatMap(fuente => fuente.variables || []);
}

async function consultarCatalogoVariablesPrisma(proyectoId) {
    const catalogos = await consultarVariablesPrismaPorProyecto([proyectoId]);
    return catalogos.get(proyectoId) || { proyecto_id: proyectoId, fuentes: [] };
}

// ---------- ESQUEMA (se actualiza solo al arrancar; seguro de repetir) ----------
// Regla de la base: SIN llaves foráneas. Solo se guardan datos, no relaciones.
async function prepararEsquema() {
    // 1. Quitar llaves foráneas heredadas solo de las tablas propias de MIDAS.
    await pool.query(`
        DO $$
        DECLARE r record;
        BEGIN
            FOR r IN
                SELECT c.conrelid::regclass AS t, c.conname
                FROM pg_constraint c
                JOIN pg_class tabla ON tabla.oid = c.conrelid
                JOIN pg_namespace esquema ON esquema.oid = tabla.relnamespace
                WHERE c.contype = 'f'
                  AND esquema.nspname = 'public'
                  AND tabla.relname IN ('variables', 'metrica', 'metrica_historica')
            LOOP
                EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.t, r.conname);
            END LOOP;
        END $$`);

    // 2. Variables: proyecto al que pertenecen (id y nombre de PRISMA, solo como dato)
    await pool.query(`ALTER TABLE public.variables
        ADD COLUMN IF NOT EXISTS proyecto_id INTEGER,
        ADD COLUMN IF NOT EXISTS proyecto_nombre VARCHAR(300)`);

    // 2b. El mismo nombre de variable puede repetirse entre proyectos y países;
    //     lo que no puede repetirse es nombre + proyecto + país
    await pool.query("DROP INDEX IF EXISTS public.uq_variables_nombre_pais");
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_variables_nombre_proyecto_pais
        ON public.variables (lower(nombre), COALESCE(pais_codigo, ''), COALESCE(proyecto_id, 0))`);

    // 3. Métricas: proyecto, tabla, formato y estado (borrador -> activa -> desactivada)
    await pool.query(`ALTER TABLE public.metrica
        ADD COLUMN IF NOT EXISTS proyecto_id INTEGER,
        ADD COLUMN IF NOT EXISTS proyecto_nombre VARCHAR(300),
        ADD COLUMN IF NOT EXISTS tipo_resultado VARCHAR(10),
        ADD COLUMN IF NOT EXISTS capa SMALLINT,
        ADD COLUMN IF NOT EXISTS grupo_global_id INTEGER,
        ADD COLUMN IF NOT EXISTS nombre_tabla VARCHAR(63),
        ADD COLUMN IF NOT EXISTS formato VARCHAR(10),
        ADD COLUMN IF NOT EXISTS estado VARCHAR(12) NOT NULL DEFAULT 'borrador',
        ADD COLUMN IF NOT EXISTS variables_usadas TEXT[] NOT NULL DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS metricas_usadas TEXT[] NOT NULL DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS enviada_en TIMESTAMP,
        ADD COLUMN IF NOT EXISTS desactivada_en TIMESTAMP,
        ADD COLUMN IF NOT EXISTS desactivada_por VARCHAR(100)`);

    await pool.query("UPDATE public.metrica SET capa = 3 WHERE capa IS NULL");
    // El nivel "por ejecución" (1) ya no existe: lo que hubiera pasa a "por iniciativa" (2)
    await pool.query("UPDATE public.metrica SET capa = 2 WHERE capa = 1");
    await pool.query(`ALTER TABLE public.metrica
        ALTER COLUMN capa SET DEFAULT 2,
        ALTER COLUMN capa SET NOT NULL`);

    await pool.query(`UPDATE public.metrica m
        SET tipo_resultado = CASE WHEN EXISTS (
            SELECT 1
            FROM public.metrica otra
            WHERE lower(otra.nombre) = lower(m.nombre)
              AND COALESCE(otra.proyecto_id, 0) <> COALESCE(m.proyecto_id, 0)
        ) THEN 'global' ELSE 'unica' END
        WHERE m.tipo_resultado IS NULL`);
    await pool.query(`ALTER TABLE public.metrica
        ALTER COLUMN tipo_resultado SET DEFAULT 'unica',
        ALTER COLUMN tipo_resultado SET NOT NULL`);
    await pool.query("ALTER TABLE public.metrica DROP CONSTRAINT IF EXISTS metrica_tipo_resultado_check");
    await pool.query(`ALTER TABLE public.metrica
        ADD CONSTRAINT metrica_tipo_resultado_check
        CHECK (tipo_resultado IN ('global', 'unica'))`);
    await pool.query("ALTER TABLE public.metrica DROP CONSTRAINT IF EXISTS metrica_capa_check");
    await pool.query(`ALTER TABLE public.metrica
        ADD CONSTRAINT metrica_capa_check CHECK (capa BETWEEN 2 AND 4)`);

    // Detalle anual: lo que generó cada grupo en cada mes cerrado (en dólares). Una vez guardado el mes no se recalcula
    await pool.query(`CREATE TABLE IF NOT EXISTS public.detalle_anual_mes (
        mes DATE NOT NULL,
        grupo_id INTEGER NOT NULL,
        grupo_nombre VARCHAR(100) NOT NULL,
        valor NUMERIC(24,6),
        metricas INTEGER NOT NULL DEFAULT 0,
        cerrado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (mes, grupo_id)
    )`);

    // Tipo de cambio vigente desde el dólar (el último leído de la API o corregido a mano)
    await pool.query(`CREATE TABLE IF NOT EXISTS public.tipo_cambio (
        moneda VARCHAR(3) PRIMARY KEY,
        tasa NUMERIC(18,6) NOT NULL CHECK (tasa > 0),
        actualizado_en TIMESTAMP NOT NULL DEFAULT NOW(),
        actualizado_por INTEGER
    )`);
    for (const [moneda, tasa] of Object.entries(TASAS_INICIALES)) {
        await pool.query("INSERT INTO public.tipo_cambio (moneda, tasa) VALUES ($1, $2) ON CONFLICT (moneda) DO NOTHING", [moneda, tasa]);
    }
    // Tipo de cambio de cada mes (lo guarda la lectura automática al comenzar el mes o un administrador)
    await prepararTablaTiposCambioMes(pool);
    await prepararTablaPermisos(pool);

    await pool.query(`CREATE TABLE IF NOT EXISTS public.grupo_metrica_global (
        id SERIAL PRIMARY KEY,
        nombre VARCHAR(100) NOT NULL,
        descripcion VARCHAR(500),
        creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        editado_en TIMESTAMP
    )`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS grupo_metrica_global_nombre_uq
        ON public.grupo_metrica_global (lower(nombre))`);

    // Conserva la consolidación previa creando un grupo por cada nombre Global existente.
    await pool.query(`INSERT INTO public.grupo_metrica_global (nombre, descripcion)
        SELECT DISTINCT ON (lower(trim(nombre))) trim(nombre), NULLIF(trim(descripcion), '')
        FROM public.metrica
        WHERE tipo_resultado = 'global' AND trim(nombre) <> ''
        ORDER BY lower(trim(nombre)), id
        ON CONFLICT DO NOTHING`);
    await pool.query(`UPDATE public.metrica m
        SET grupo_global_id = g.id
        FROM public.grupo_metrica_global g
        WHERE m.tipo_resultado = 'global'
          AND m.grupo_global_id IS NULL
          AND lower(trim(m.nombre)) = lower(g.nombre)`);
    await pool.query(`UPDATE public.metrica SET grupo_global_id = NULL WHERE tipo_resultado = 'unica'`);
    await pool.query(`CREATE INDEX IF NOT EXISTS metrica_grupo_global_idx
        ON public.metrica (grupo_global_id) WHERE tipo_resultado = 'global'`);

    // Métricas que ya existían (sin tabla): pasan a activas o desactivadas según estaban
    await pool.query(`UPDATE public.metrica
        SET estado = CASE WHEN habilitada THEN 'activa' ELSE 'desactivada' END,
            formato = 'texto', enviada_en = creado_en,
            desactivada_en = CASE WHEN habilitada THEN NULL ELSE COALESCE(habilitada_en, NOW()) END
        WHERE nombre_tabla IS NULL AND estado = 'borrador'`);

    // El nombre de una métrica puede repetirse entre proyectos; el de la tabla no
    await pool.query("ALTER TABLE public.metrica DROP CONSTRAINT IF EXISTS metrica_nombre_key");
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS metrica_nombre_proyecto_uq
        ON public.metrica (lower(nombre), COALESCE(proyecto_id, 0))`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS metrica_tabla_uq
        ON public.metrica (lower(nombre_tabla)) WHERE nombre_tabla IS NOT NULL`);
}

// ---------- ROLES Y PERMISOS ----------
// Qué puede hacer cada rol se configura en Usuarios > Roles y permisos (ver permisos.js).
// admin_super siempre lo puede todo.

// ---------- UTILIDADES DE VALIDACIÓN ----------

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Letras, números, espacios y los símbolos de una fórmula: + - * / ( ) . , % ^ = < >
const ECUACION_REGEX = /^[\p{L}\p{N}_\s+\-*/().,%^=<>]+$/u;

// Quita espacios y pasa a minúsculas, para que Admin@x.com y admin@x.com sean la misma cuenta
function normalizarEmail(valor) {
    return typeof valor === "string" ? valor.trim().toLowerCase() : "";
}

function textoLimpio(valor) {
    return typeof valor === "string" ? valor.trim() : "";
}

// Devuelve el id como número entero positivo, o null si no es válido
function idValido(valor) {
    const n = Number(valor);
    return Number.isInteger(n) && n > 0 ? n : null;
}

// Devuelve un mensaje de error, o null si todo está bien
function errorDatosUsuario(nombre, email) {
    if (nombre.length > 100) return "El nombre no puede superar 100 caracteres";
    if (email.length > 150) return "El correo no puede superar 150 caracteres";
    if (!EMAIL_REGEX.test(email)) return "El correo no es válido";
    if (!email.endsWith("@sonda.com")) return "El correo debe ser corporativo (@sonda.com)";
    return null;
}

function errorClave(password) {
    if (typeof password !== "string" || password.length < 8) {
        return "La contraseña debe tener al menos 8 caracteres";
    }
    if (password.length > 72) {
        return "La contraseña no puede superar 72 caracteres";
    }
    return null;
}

// Devuelve el número (puede ser negativo o decimal), o null si no es válido
function numeroDecimal(valor) {
    if (typeof valor !== "string" && typeof valor !== "number") return null;
    if (typeof valor === "string" && valor.trim() === "") return null;

    const n = Number(valor);
    if (!Number.isFinite(n) || Math.abs(n) >= 1e13) return null; // cabe en NUMERIC(18,4)
    return n;
}

function datosVariable(body) {
    const nombre = textoLimpio(body.nombre);
    const valor = numeroDecimal(body.valor);
    const pais = textoLimpio(body.pais_codigo).toUpperCase();

    if (!nombre) return { error: "El nombre de la variable es obligatorio" };
    if (nombre.length > 100) return { error: "El nombre no puede superar 100 caracteres" };
    if (valor === null) return { error: "El dato debe ser un número válido" };
    if (pais.length > 5) return { error: "El país no es válido" };

        return { nombre, valor, pais: pais || null };
    }

// true si el país está en PRISMA (o si no se indicó país)
async function paisValido(codigo) {
    if (!codigo) return true;
    return (await proyectosPrisma.paises()).some(p => p.codigo === codigo);
}

// Ejecuta varias consultas como una sola operación: o se guardan todas o ninguna
async function transaccion(trabajo) {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const resultado = await trabajo(client);
        await client.query("COMMIT");
        return resultado;
    } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

// ---------- LÍMITE DE INTENTOS (las rutas públicas) ----------
// Se guardan en memoria: al reiniciar el servidor los contadores vuelven a cero

// Login: bloqueo progresivo por IP (5 fallos = 1 min, y sube un minuto por fallo; al 10.º, 1 hora)
const bloqueoLogin = crearBloqueoLogin();
setInterval(() => bloqueoLogin.limpiar(), 10 * 60 * 1000).unref();

// Responde 429 con cuánto falta para poder volver a intentar
function responderBloqueo(res, esperaMs, mensaje) {
    res.set("Retry-After", String(Math.ceil(esperaMs / 1000)));
    return res.status(429).json({ codigo: "BLOQUEADO", segundos: Math.ceil(esperaMs / 1000), mensaje: mensaje + " Vuelve a intentarlo en " + textoEspera(esperaMs) + "." });
}

const limitarRegistro = rateLimit({
    windowMs: 60 * 60 * 1000,      // ventana de 1 hora
    limit: 10,                     // 10 registros por IP
    standardHeaders: true,
    legacyHeaders: false,
    message: { mensaje: "Demasiados registros desde este equipo. Inténtalo más tarde." }
});

// ---------- MIDDLEWARES ----------

async function verificarToken(req, res, next) {
    // El navegador manda el token en una cookie HttpOnly; los clientes de API (Power BI, scripts) en "Authorization: Bearer ..."
    const cookie = sesion.leerCookies(req.headers.cookie)[sesion.NOMBRE_COOKIE];
    const authHeader = req.headers.authorization;
    const token = cookie || (authHeader && authHeader.split(" ")[1]);

    if (!token) {
        return res.status(401).json({ mensaje: "Token requerido" });
    }

    // Con cookie, una petición que cambia datos debe venir de la propia página (defensa extra además de SameSite=Strict)
    if (cookie && !["GET", "HEAD", "OPTIONS"].includes(req.method)
        && !sesion.origenPermitido(req.headers.origin, req.headers.host, ORIGENES_CON_COOKIE)) {
        return res.status(403).json({ mensaje: "Origen no permitido" });
    }

    // 1. Validar la firma y la fecha del token
    let datos;
    try {
        datos = jwt.verify(token, process.env.JWT_SECRET);
    } catch (error) {
        return res.status(401).json({ mensaje: "Token inválido o expirado" });
    }

    // 2. Revisar en la base que la cuenta siga existiendo y activa
    //    (así, si un admin desactiva a alguien, su sesión abierta deja de servir)
    try {
        const result = await pool.query(
            "SELECT activo, rol FROM public.usuarios WHERE id = $1",
            [datos.id]
        );

        if (result.rows.length === 0 || !result.rows[0].activo) {
            return res.status(401).json({ mensaje: "Cuenta no disponible" });
        }

        // El rol se toma de la base y no del token, para que un cambio de rol
        // hecho por un admin aplique de inmediato aunque el token siga vivo
        req.user = { ...datos, rol: result.rows[0].rol };
        next(); // pasa a la ruta
    } catch (error) {
        // Un fallo de la base no debe cerrar la sesión del usuario
        console.error(error);
        return res.status(500).json({ mensaje: "Error del servidor" });
    }
}

const permisos = crearPermisos({ pool });

// Deja pasar si el rol tiene al menos uno de los permisos indicados. Siempre va DESPUÉS de verificarToken
function requiere(...claves) {
    return async (req, res, next) => {
        try {
            for (const clave of claves) {
                if (await permisos.tiene(req.user.rol, clave)) return next();
            }
            res.status(403).json({ mensaje: "No tienes permiso para esta acción" });
        } catch (error) {
            console.error("No se pudieron revisar los permisos:", error);
            res.status(500).json({ mensaje: "Error del servidor" });
        }
    };
}

// ---------- DATOS DE LA SESIÓN ACTUAL ----------

// Rol y nombre actuales de quien tiene la sesión abierta (salen de la base, no del token)
app.get("/yo", verificarToken, async (req, res) => {
    try {
        const result = await pool.query(
            "SELECT id, nombre, email, rol FROM public.usuarios WHERE id = $1",
            [req.user.id]
        );
        res.json({ ...result.rows[0], permisos: await permisos.delRol(result.rows[0].rol) });
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// ---------- VARIABLES ----------

// Países disponibles (salen de la réplica de PRISMA)
app.get("/paises", verificarToken, async (req, res) => {
    try {
        res.json(await proyectosPrisma.paises());
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// ---------- PROYECTOS (salen de PRISMA, solo lectura) ----------
app.get("/proyectos", verificarToken, async (req, res) => {
    try {
        res.json(await proyectosPrisma.implementados());
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// De dónde salen los proyectos que se muestran: API y copia local, siempre por separado
app.get("/prisma/estado", verificarToken, async (req, res) => {
    try {
        res.json(await proyectosPrisma.estado());
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// Devuelve el nombre del proyecto si existe en PRISMA, o null
async function nombreProyecto(id) {
    return proyectosPrisma.nombre(id);
}

// ---------- MOTOR DE ECUACIONES ----------
// El cálculo está en ecuaciones.js; aquí se reúnen los datos de cada proyecto.

async function cargarContextos(proyectosIds, periodo = null) {
    const idsUnicos = [...new Set(proyectosIds)];
    if (!idsUnicos.length) return new Map();

    const idsNumericos = idsUnicos.filter(Number.isInteger);
    const [vars, mets, variablesPrisma] = await Promise.all([
        pool.query(
            `SELECT nombre, valor, proyecto_id FROM public.variables
             WHERE habilitada = true AND (proyecto_id = ANY($1::integer[]) OR proyecto_id IS NULL)`,
            [idsNumericos]
        ),
        pool.query(
            `SELECT nombre, ecuacion, proyecto_id FROM public.metrica
             WHERE estado = 'activa' AND proyecto_id = ANY($1::integer[])`,
            [idsNumericos]
        ),
        consultarVariablesPrismaPorProyecto(idsNumericos, periodo)
    ]);

    return new Map(idsUnicos.map(proyectoId => [
        proyectoId,
        construirContexto(
            proyectoId,
            vars.rows.filter(variable => variable.proyecto_id === null || variable.proyecto_id === proyectoId),
            mets.rows.filter(metrica => metrica.proyecto_id === proyectoId),
            aplanarVariablesPrisma(variablesPrisma.get(proyectoId))
        )
    ]));
}

async function cargarContexto(proyectoId) {
    const contextos = await cargarContextos([proyectoId]);
    return contextos.get(proyectoId);
}

// Valida y calcula; devuelve {valor, detalle} o lanza ErrorEcuacion
async function calcular(ecuacion, proyectoId) {
    const ctx = await cargarContexto(proyectoId);
    return evaluar(ecuacion, ctx);
}

// ---------- VARIABLES ----------

// ¿Alguna métrica ya enviada usa esta variable? Entonces queda bloqueada
const SQL_EN_USO = `EXISTS (
    SELECT 1 FROM public.metrica m
    WHERE m.estado <> 'borrador'
      AND lower(v.nombre) = ANY (m.variables_usadas))`;

// Métricas activas que usan la variable: mientras haya alguna, no se puede desactivar
const SQL_USADA_POR = `COALESCE((
    SELECT json_agg(json_build_object('id', m.id, 'nombre', m.nombre, 'proyecto', m.proyecto_nombre)
                    ORDER BY lower(m.nombre), m.id)
    FROM public.metrica m
    WHERE m.estado = 'activa' AND lower(v.nombre) = ANY (m.variables_usadas)), '[]'::json)`;

async function variableEnUso(id) {
    const r = await pool.query(`SELECT ${SQL_EN_USO} AS en_uso FROM public.variables v WHERE v.id = $1`, [id]);
    return r.rowCount > 0 && r.rows[0].en_uso;
}

const MSG_BLOQUEADA = "Esta variable ya se usa en una métrica enviada: ya no se puede modificar";
const MSG_VARIABLE_REPETIDA = "Ya existe una variable con ese nombre y país";

async function variableRepetida(nombre, pais, id = null) {
    const result = await pool.query(
        `SELECT EXISTS (
            SELECT 1 FROM public.variables
            WHERE lower(nombre) = lower($1)
              AND COALESCE(pais_codigo, '') = COALESCE($2, '')
              AND ($3::integer IS NULL OR id <> $3)
        ) AS repetida`,
        [nombre, pais, id]
    );
    return result.rows[0].repetida;
}

app.get("/variables", verificarToken, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT v.id, v.nombre, v.valor, v.pais_codigo,
                    v.proyecto_id, v.proyecto_nombre, ${SQL_EN_USO} AS en_uso,
                    ${SQL_USADA_POR} AS usada_por,
                    v.habilitada, v.creado_en, v.editado_en, v.habilitada_en,
                    uc.nombre AS creado_por, um.nombre AS modificado_por
             FROM public.variables v
             LEFT JOIN public.usuarios uc ON uc.id = v.creado_por
             LEFT JOIN public.usuarios um ON um.id = v.modificado_por
             ORDER BY v.id`
        );

        // El nombre del país viene de PRISMA; si no responde, se muestra el código
        try {
            const paises = new Map((await proyectosPrisma.paises()).map(p => [p.codigo, p.nombre]));
            result.rows.forEach(r => { r.pais = paises.get(r.pais_codigo) || null; });
        } catch (e) {
            console.error("No se pudo leer PRISMA:", e.message);
        }
        res.json(result.rows);
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

app.get("/variables/prisma", verificarToken, async (req, res) => {
    const proyecto = idValido(req.query.proyecto_id);
    if (proyecto === null) return res.status(400).json({ mensaje: "Selecciona un proyecto válido" });
    try {
        const catalogo = await consultarCatalogoVariablesPrisma(proyecto);
        res.json(catalogo);
    } catch (error) {
        console.error("No se pudo cargar el catálogo de variables de PRISMA:", error);
        res.status(500).json({ mensaje: "No se pudo consultar las fuentes de variables en PRISMA. Revisa la conexión y el esquema configurado." });
    }
});

// Agregar: admin_super y admin
app.post("/variables", verificarToken, requiere("variables.crear"), async (req, res) => {
    try {
        const datos = datosVariable(req.body || {});
        if (datos.error) return res.status(400).json({ mensaje: datos.error });
        if (!(await paisValido(datos.pais))) {
            return res.status(400).json({ mensaje: "El país no existe en PRISMA" });
        }
        if (await variableRepetida(datos.nombre, datos.pais)) {
            return res.status(409).json({ mensaje: MSG_VARIABLE_REPETIDA });
        }
        const result = await pool.query(
            `INSERT INTO public.variables (nombre, valor, pais_codigo, proyecto_id, proyecto_nombre, creado_por)
             VALUES ($1, $2, $3, NULL, NULL, $4)
             RETURNING id`,
            [datos.nombre, datos.valor, datos.pais, req.user.id]
        );
        res.status(201).json(result.rows[0]);
    } catch (error) {
        if (error.code === "23505") {
            return res.status(409).json({ mensaje: MSG_VARIABLE_REPETIDA });
        }
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// Editar: solo admin_super y solo antes de que una métrica enviada la use
app.put("/variables/:id", verificarToken, requiere("variables.editar"), async (req, res) => {
    try {
        const id = idValido(req.params.id);
        if (id === null) return res.status(400).json({ mensaje: "Id inválido" });

        const datos = datosVariable(req.body || {});
        if (datos.error) return res.status(400).json({ mensaje: datos.error });
        if (!(await paisValido(datos.pais))) {
            return res.status(400).json({ mensaje: "El país no existe en PRISMA" });
        }
        if (await variableEnUso(id)) return res.status(409).json({ mensaje: MSG_BLOQUEADA });
        if (await variableRepetida(datos.nombre, datos.pais, id)) {
            return res.status(409).json({ mensaje: MSG_VARIABLE_REPETIDA });
        }

        const result = await pool.query(
            `UPDATE public.variables
             SET nombre = $1, valor = $2, pais_codigo = $3, proyecto_id = NULL, proyecto_nombre = NULL,
                 editado_en = NOW(), modificado_por = $4
             WHERE id = $5
             RETURNING id`,
            [datos.nombre, datos.valor, datos.pais, req.user.id, id]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ mensaje: "Variable no encontrada" });
        }
        res.json(result.rows[0]);
    } catch (error) {
        if (error.code === "23505") {
            return res.status(409).json({ mensaje: MSG_VARIABLE_REPETIDA });
        }
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// Desactivar o reactivar: solo admin_super. Para desactivar, ninguna métrica activa puede usarla:
// si alguna la usa, se devuelve la lista de las que faltan por desactivar
function cambiarEstadoVariable(habilitada) {
    return async (req, res) => {
        try {
            const id = idValido(req.params.id);
            if (id === null) return res.status(400).json({ mensaje: "Id inválido" });
            if (!habilitada) {
                const r = await pool.query(`SELECT ${SQL_USADA_POR} AS usada_por FROM public.variables v WHERE v.id = $1`, [id]);
                const usadaPor = r.rowCount ? r.rows[0].usada_por : [];
                if (usadaPor.length) {
                    return res.status(409).json({
                        mensaje: "Primero desactiva " + (usadaPor.length === 1 ? "la métrica que la usa: " : "las " + usadaPor.length + " métricas que la usan: ") +
                            usadaPor.map(m => m.nombre + (m.proyecto ? " (" + m.proyecto + ")" : "")).join(", "),
                        metricas: usadaPor
                    });
                }
            }

            const result = await pool.query(
                `UPDATE public.variables
                 SET habilitada = $1, habilitada_en = NOW(), modificado_por = $2
                 WHERE id = $3 AND habilitada <> $1
                 RETURNING id`,
                [habilitada, req.user.id, id]
            );

            if (result.rowCount === 0) {
                return res.status(404).json({ mensaje: "Variable no encontrada o ya estaba en ese estado" });
            }
            res.json({ mensaje: "Estado actualizado" });
        } catch (error) {
            console.error(error);
            res.status(500).json({ mensaje: "Error del servidor" });
        }
    };
}

app.patch("/variables/:id/desactivar", verificarToken, requiere("variables.estado"), cambiarEstadoVariable(false));
app.patch("/variables/:id/activar", verificarToken, requiere("variables.estado"), cambiarEstadoVariable(true));

// Eliminar: solo admin_super y solo variables ya desactivadas
app.delete("/variables/:id", verificarToken, requiere("variables.eliminar"), async (req, res) => {
    try {
        const id = idValido(req.params.id);
        if (id === null) return res.status(400).json({ mensaje: "Id inválido" });
        if (await variableEnUso(id)) return res.status(409).json({ mensaje: MSG_BLOQUEADA });

        const result = await pool.query(
            "DELETE FROM public.variables WHERE id = $1 AND habilitada = false",
            [id]
        );

        if (result.rowCount === 0) {
            return res.status(400).json({ mensaje: "Solo se pueden eliminar variables desactivadas" });
        }
        res.json({ mensaje: "Variable eliminada" });
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// ---------- GRUPOS DE MÉTRICAS GLOBALES ----------
function datosGrupoGlobal(body) {
    const nombre = textoLimpio(body.nombre);
    const descripcion = textoLimpio(body.descripcion);
    if (!nombre) return { error: "El nombre del grupo es obligatorio" };
    if (nombre.length > 100) return { error: "El nombre no puede superar 100 caracteres" };
    if (descripcion.length > 500) return { error: "La descripción no puede superar 500 caracteres" };
    return { nombre, descripcion: descripcion || null };
}

app.get("/grupos-globales", verificarToken, async (req, res) => {
    try {
        const resultado = await pool.query(
            `SELECT g.id, g.nombre, g.descripcion, g.creado_en, g.editado_en,
                    COUNT(m.id)::integer AS metricas_asignadas
             FROM public.grupo_metrica_global g
             LEFT JOIN public.metrica m ON m.grupo_global_id = g.id
             GROUP BY g.id
             ORDER BY lower(g.nombre), g.id`
        );
        res.json(resultado.rows);
    } catch (error) {
        console.error("No se pudieron cargar los grupos Globales:", error);
        res.status(500).json({ mensaje: "No se pudieron cargar los grupos Globales" });
    }
});

app.post("/grupos-globales", verificarToken, requiere("grupos.crear"), async (req, res) => {
    const datos = datosGrupoGlobal(req.body || {});
    if (datos.error) return res.status(400).json({ mensaje: datos.error });
    try {
        const resultado = await pool.query(
            `INSERT INTO public.grupo_metrica_global (nombre, descripcion)
             VALUES ($1, $2)
             RETURNING id, nombre, descripcion`,
            [datos.nombre, datos.descripcion]
        );
        res.status(201).json(resultado.rows[0]);
    } catch (error) {
        if (error.code === "23505") {
            return res.status(409).json({ mensaje: "Ya existe un grupo con ese nombre" });
        }
        console.error("No se pudo crear el grupo Global:", error);
        res.status(500).json({ mensaje: "No se pudo crear el grupo Global" });
    }
});

app.put("/grupos-globales/:id", verificarToken, requiere("grupos.editar"), async (req, res) => {
    const id = idValido(req.params.id);
    if (id === null) return res.status(400).json({ mensaje: "Id inválido" });
    const datos = datosGrupoGlobal(req.body || {});
    if (datos.error) return res.status(400).json({ mensaje: datos.error });
    try {
        const resultado = await pool.query(
            `UPDATE public.grupo_metrica_global
             SET nombre = $1, descripcion = $2, editado_en = NOW()
             WHERE id = $3
             RETURNING id, nombre, descripcion`,
            [datos.nombre, datos.descripcion, id]
        );
        if (!resultado.rowCount) return res.status(404).json({ mensaje: "Grupo Global no encontrado" });
        res.json(resultado.rows[0]);
    } catch (error) {
        if (error.code === "23505") {
            return res.status(409).json({ mensaje: "Ya existe un grupo con ese nombre" });
        }
        console.error("No se pudo actualizar el grupo Global:", error);
        res.status(500).json({ mensaje: "No se pudo actualizar el grupo Global" });
    }
});

app.delete("/grupos-globales/:id", verificarToken, requiere("grupos.eliminar"), async (req, res) => {
    const id = idValido(req.params.id);
    if (id === null) return res.status(400).json({ mensaje: "Id inválido" });
    try {
        const resultado = await pool.query(
            `DELETE FROM public.grupo_metrica_global g
             WHERE g.id = $1
               AND NOT EXISTS (
                   SELECT 1 FROM public.metrica m WHERE m.grupo_global_id = g.id
               )
             RETURNING g.id`,
            [id]
        );
        if (resultado.rowCount) return res.json({ mensaje: "Grupo Global eliminado" });

        const existe = await pool.query("SELECT 1 FROM public.grupo_metrica_global WHERE id = $1", [id]);
        if (!existe.rowCount) return res.status(404).json({ mensaje: "Grupo Global no encontrado" });
        return res.status(409).json({
            mensaje: "No se puede eliminar un grupo que tiene métricas asignadas. Reasigna o elimina primero sus métricas."
        });
    } catch (error) {
        console.error("No se pudo eliminar el grupo Global:", error);
        res.status(500).json({ mensaje: "No se pudo eliminar el grupo Global" });
    }
});

// ---------- CÁLCULOS DE MÉTRICAS POR PROYECTO ----------
// Flujo: borrador (se edita) -> rectificar y enviar -> activa (bloqueada) -> desactivada (va al historial)

const TABLA_REGEX = /^[a-z][a-z0-9_]{2,62}$/;

// Valida los campos de una métrica en borrador
async function datosMetrica(body) {
    const nombre = textoLimpio(body.nombre);
    const tabla = textoLimpio(body.nombre_tabla).toLowerCase();
    const ecuacion = textoLimpio(body.ecuacion);
    const descripcion = textoLimpio(body.descripcion);
    const proyecto = idValido(body.proyecto_id);
    // Todas las métricas son Globales: se suman dentro de su grupo
    const tipoResultado = "global";
    const capa = body.capa === undefined ? 3 : Number(body.capa);
    const grupoGlobal = idValido(body.grupo_global_id);

    if (proyecto === null) return { error: "Elige un proyecto" };
    if (!nombre) return { error: "El nombre de la métrica es obligatorio" };
    if (nombre.length > 100) return { error: "El nombre no puede superar 100 caracteres" };
    if (capa !== 2 && capa !== 3 && capa !== 4) {
        return { error: "Elige un nivel de detalle válido: global, por iniciativa o anual" };
    }
    if (grupoGlobal === null) {
        return { error: "Asigna la métrica a un grupo" };
    }
    if (!TABLA_REGEX.test(tabla)) {
        return { error: "El nombre de la tabla debe empezar con letra y usar solo minúsculas, números y guion bajo (3 a 63 caracteres). Ej: ahorro_horas_proyecto" };
    }
    if (!ecuacion) return { error: "La ecuación es obligatoria" };
    if (ecuacion.length > 500) return { error: "La ecuación no puede superar 500 caracteres" };
    if (descripcion.length > 500) return { error: "La descripción no puede superar 500 caracteres" };

    const proyectoNom = await nombreProyecto(proyecto);
    if (!proyectoNom) return { error: "El proyecto no existe o no está implementado en PRISMA" };
    if (grupoGlobal !== null) {
        const grupo = await pool.query("SELECT 1 FROM public.grupo_metrica_global WHERE id = $1", [grupoGlobal]);
        if (!grupo.rowCount) return { error: "El grupo Global seleccionado no existe" };
    }

    try {
        await calcular(ecuacion, proyecto); // la ecuación debe poder calcularse
    } catch (e) {
        // Un borrador se puede guardar aunque PRISMA aún no tenga el dato; para enviarlo sí debe calcularse
        if (!(e instanceof ErrorEcuacion)) throw e;
        if (!(e instanceof ErrorSinDato)) return { error: "Ecuación: " + e.message };
    }
    return {
        nombre,
        tabla,
        ecuacion,
        descripcion: descripcion || null,
        proyecto,
        proyectoNom,
        tipoResultado,
        capa,
        grupoGlobal
    };
}

async function obtenerHorasAhorradasMensualesAcumuladas() {
    // Como las ejecuciones: solo las iniciativas con alguna métrica activa
    return horasMensuales(pool, 36, CON_METRICAS);
}
async function obtenerResumenDashboard() {
    if (cacheResumenDashboard && Date.now() - cacheResumenDashboard.creadoEn < TIEMPO_CACHE_RESUMEN_MS) {
        return cacheResumenDashboard.datos;
    }

    const [metricas, proyectos] = await Promise.all([
        pool.query(
            `SELECT m.id, m.nombre, m.proyecto_id, m.proyecto_nombre, m.tipo_resultado, m.capa,
                    m.grupo_global_id, g.nombre AS grupo_global_nombre,
                    g.descripcion AS grupo_global_descripcion, m.ecuacion, m.descripcion
             FROM public.metrica m
             LEFT JOIN public.grupo_metrica_global g ON g.id = m.grupo_global_id
             WHERE m.estado = 'activa'
             ORDER BY m.enviada_en DESC NULLS LAST, m.id DESC`
        ),
        proyectosPrisma.implementados().catch(error => {
            console.error("No se pudo contar los proyectos de PRISMA:", error.message);
            return null;
        })
    ]);

    let paisesPorProyecto = new Map();
    let contextos = new Map();
    if (metricas.rows.length) {
        const idsProyecto = metricas.rows.map(metrica => metrica.proyecto_id);
        const [datosPaises, contextosCargados] = await Promise.all([
            proyectosPrisma.paisesPorProyecto(idsProyecto.filter(Number.isInteger)).catch(error => {
                console.error("No se pudieron cargar los países de los proyectos:", error.message);
                return new Map();
            }),
            cargarContextos(idsProyecto)
        ]);
        paisesPorProyecto = datosPaises;
        contextos = contextosCargados;
    }

    const resultados = metricas.rows.map(metrica => {
        try {
            const contexto = contextos.get(metrica.proyecto_id);
            if (!contexto) throw new Error("No se encontró el contexto del proyecto " + metrica.proyecto_id);
            const resultado = evaluar(metrica.ecuacion, contexto);
            return {
                id: metrica.id,
                nombre: metrica.nombre,
                proyecto_id: metrica.proyecto_id,
                proyecto_nombre: metrica.proyecto_nombre,
                pais_nombre: paisesPorProyecto.get(metrica.proyecto_id) || null,
                tipo_resultado: metrica.tipo_resultado,
                capa: metrica.capa,
                grupo_global_id: metrica.grupo_global_id,
                grupo_global_nombre: metrica.grupo_global_nombre,
                grupo_global_descripcion: metrica.grupo_global_descripcion,
                descripcion: metrica.descripcion,
                valor: resultado.valor,
                error: null
            };
        } catch (error) {
            if (!(error instanceof ErrorEcuacion)) throw error;
            return {
                id: metrica.id,
                nombre: metrica.nombre,
                proyecto_id: metrica.proyecto_id,
                proyecto_nombre: metrica.proyecto_nombre,
                pais_nombre: paisesPorProyecto.get(metrica.proyecto_id) || null,
                tipo_resultado: metrica.tipo_resultado,
                capa: metrica.capa,
                grupo_global_id: metrica.grupo_global_id,
                grupo_global_nombre: metrica.grupo_global_nombre,
                grupo_global_descripcion: metrica.grupo_global_descripcion,
                descripcion: metrica.descripcion,
                valor: null,
                error: error instanceof ErrorSinDato ? error.message : "No se pudo calcular esta métrica con los datos actuales."
            };
        }
    });

    let inicioContador = null;
    try {
        const r = await pool.query(`SELECT min(fecha_implementacion)::date::text AS inicio
            FROM public.prisma_iniciativa WHERE fuera_de_alcance_en IS NULL`);
        inicioContador = r.rows[0].inicio;
    } catch (error) {
        console.error("No se pudo leer la fecha de inicio del contador:", error.message);
    }

    // Ejecuciones que las iniciativas reportaron a PRISMA desde el inicio: detalle del mes en curso + meses cerrados
    let ejecucionesPrisma = null;
    try {
        const r = await pool.query(`SELECT
                (SELECT COUNT(*) FROM public.prisma_ejecucion WHERE upper(codigo) IN ${CON_METRICAS})::int
                    + (SELECT COALESCE(SUM(total), 0) FROM public.prisma_ejecucion_cierre WHERE upper(codigo) IN ${CON_METRICAS})::int AS total,
                (SELECT COUNT(*) FROM public.prisma_ejecucion WHERE estatus = 'EXITOSA' AND upper(codigo) IN ${CON_METRICAS})::int
                    + (SELECT COALESCE(SUM(exitosas), 0) FROM public.prisma_ejecucion_cierre WHERE upper(codigo) IN ${CON_METRICAS})::int AS exitosas,
                LEAST((SELECT MIN(dia) FROM public.prisma_ejecucion WHERE upper(codigo) IN ${CON_METRICAS}),
                      (SELECT MIN(mes) FROM public.prisma_ejecucion_cierre WHERE upper(codigo) IN ${CON_METRICAS}))::text AS desde`);
        if (r.rows[0].total > 0) ejecucionesPrisma = r.rows[0];
    } catch (error) {
        console.error("No se pudieron contar las ejecuciones de PRISMA:", error.message);
    }

    const resumen = {
        inicio_contador: inicioContador,
        ejecuciones_prisma: ejecucionesPrisma,
        total_metricas: metricas.rows.length,
        total_proyectos: new Set(metricas.rows.map(metrica => metrica.proyecto_id).filter(id => id !== null)).size,
        proyectos_prisma: proyectos ? proyectos.length : null,
        metricas: resultados
    };
    cacheResumenDashboard = { creadoEn: Date.now(), datos: resumen };
    return resumen;
}

// ---------- TIPOS DE CAMBIO (para mostrar el ahorro en la moneda de cada país) ----------
// El ahorro se calcula en dólares. Al comenzar cada mes (o al reiniciar, si faltan)
// MIDAS lee las tasas de una API de tipos de cambio y las guarda como el valor del mes (tipo_cambio_mes), fijo todo el mes.
// public.tipo_cambio conserva la última tasa de cada moneda; un administrador puede corregirla a mano.
// Los valores iniciales son solo de referencia, hasta la primera lectura.
const TASAS_INICIALES = {
    USD: 1, ARS: 1450, BRL: 5.4, CAD: 1.4, CLP: 940, COP: 3900, CRC: 505, GTQ: 7.67, MXN: 18.5, PEN: 3.4, UYU: 40
};

// El mes en curso lo decide una API de fechas; si ninguna responde, se usa el reloj del servidor
const relojFechas = crearRelojApi();
const tiposCambio = crearTiposCambio({
    pool,
    ahora: relojFechas.ahora,
    actualizarFecha: relojFechas.actualizar,
    monedas: Object.keys(TASAS_INICIALES),
    registrarLog: registrarLogSistema,
    alGuardar: () => { cacheResumenDashboard = null; }
});
let tiposCambioAutomaticos = false;
// Los tipos de cambio salen solo de la API; escribirlos a mano queda apagado salvo TIPOS_CAMBIO_MANUAL=true
const tiposCambioManuales = () => process.env.TIPOS_CAMBIO_MANUAL === "true";

async function obtenerTiposCambio() {
    const mes = mesDe(relojFechas.ahora());
    const r = await pool.query(
        `SELECT t.moneda, t.tasa, t.actualizado_en, u.nombre AS actualizado_por,
                m.fuente, m.fecha_fuente, m.guardado_en, to_char(m.mes, 'YYYY-MM') AS mes_tasa
         FROM public.tipo_cambio t
         LEFT JOIN public.usuarios u ON u.id = t.actualizado_por
         -- La del mes en curso o, si aún no se lee, la del último mes guardado
         LEFT JOIN LATERAL (SELECT * FROM public.tipo_cambio_mes c
                            WHERE c.moneda = t.moneda AND c.mes <= $1::date ORDER BY c.mes DESC LIMIT 1) m ON TRUE
         ORDER BY t.moneda`, [mes]);
    const fuentes = new Set(r.rows.filter(f => f.moneda !== "USD").map(f => f.fuente || "inicial"));
    return {
        base: "USD",
        mes: mes.slice(0, 7),
        automatico: tiposCambioAutomaticos,
        manual_habilitado: tiposCambioManuales(),
        fuente: fuentes.size === 1 ? [...fuentes][0] : "mixta",
        tasas: Object.fromEntries(r.rows.map(f => [f.moneda, Number(f.tasa)])),
        detalle: r.rows.map(f => ({ ...f, tasa: Number(f.tasa), fuente: f.fuente || (f.moneda === "USD" ? "base" : "inicial") }))
    };
}

// Tasa de una moneda en un mes (AAAA-MM): la guardada ese mes; si no hay, la del último mes anterior que tenga;
// si tampoco, la vigente. Así un informe de un mes pasado siempre usa el tipo de cambio de ese mes.
async function tasaDelMes(moneda, mes) {
    if (moneda === "USD") return { moneda, tasa: 1, mes, fuente: "base" };
    const r = await pool.query(
        `SELECT tasa, to_char(mes, 'YYYY-MM') AS mes, fuente FROM public.tipo_cambio_mes
         WHERE moneda = $1 AND mes <= $2::date ORDER BY mes DESC LIMIT 1`, [moneda, mes + "-01"]);
    if (r.rowCount) return { moneda, tasa: Number(r.rows[0].tasa), mes: r.rows[0].mes, fuente: r.rows[0].fuente };
    const vigente = await pool.query("SELECT tasa FROM public.tipo_cambio WHERE moneda = $1", [moneda]);
    if (!vigente.rowCount) throw Object.assign(new Error("Moneda no disponible: " + moneda), { estado: 400 });
    return { moneda, tasa: Number(vigente.rows[0].tasa), mes: null, fuente: "vigente" };
}

app.get("/tipos-cambio", verificarToken, async (req, res) => {
    try {
        res.set("Cache-Control", "private, max-age=0, must-revalidate");
        res.json(await obtenerTiposCambio());
    } catch (error) {
        console.error("No se pudieron entregar los tipos de cambio:", error);
        res.status(500).json({ mensaje: "No se pudieron cargar los tipos de cambio" });
    }
});

// Cambiar una tasa: admin_super y admin. El dólar siempre vale 1
app.put("/tipos-cambio/:moneda", verificarToken, requiere("tipos_cambio.editar"), async (req, res) => {
    try {
        if (!tiposCambioManuales()) {
            return res.status(403).json({ mensaje: "Los tipos de cambio se obtienen automáticamente desde la API de tipos de cambio" });
        }
        const moneda = String(req.params.moneda || "").toUpperCase();
        if (!Object.hasOwn(TASAS_INICIALES, moneda)) return res.status(404).json({ mensaje: "Moneda no encontrada" });
        if (moneda === "USD") return res.status(400).json({ mensaje: "El dólar es la moneda base: siempre vale 1" });
        const tasa = numeroDecimal((req.body || {}).tasa);
        if (tasa === null || tasa <= 0) return res.status(400).json({ mensaje: "Escribe un valor mayor que cero" });
        await pool.query(
            `UPDATE public.tipo_cambio SET tasa = $1, actualizado_en = NOW(), actualizado_por = $2 WHERE moneda = $3`,
            [tasa, req.user.id, moneda]);
        // También queda como el valor del mes en curso: la lectura automática ya no lo reemplaza
        await pool.query(
            `INSERT INTO public.tipo_cambio_mes (mes, moneda, tasa, fuente, actualizado_por)
             VALUES ($1, $2, $3, 'manual', $4)
             ON CONFLICT (mes, moneda) DO UPDATE
                SET tasa = EXCLUDED.tasa, fuente = 'manual', fecha_fuente = NULL, guardado_en = NOW(), actualizado_por = EXCLUDED.actualizado_por`,
            [mesDe(relojFechas.ahora()), moneda, tasa, req.user.id]);
        cacheResumenDashboard = null;
        res.locals.mensajeLogSistema = "Tipo de cambio " + moneda + " actualizado a " + tasa;
        res.json(await obtenerTiposCambio());
    } catch (error) {
        console.error("No se pudo guardar el tipo de cambio:", error);
        res.status(500).json({ mensaje: "No se pudo guardar el tipo de cambio" });
    }
});

// Historial: el tipo de cambio guardado en cada mes. ?anio=2026 (por defecto, el año en curso)
app.get("/tipos-cambio/historial", verificarToken, async (req, res) => {
    try {
        const anio = /^\d{4}$/.test(String(req.query.anio || "")) ? Number(req.query.anio) : new Date().getFullYear();
        res.set("Cache-Control", "private, max-age=0, must-revalidate");
        res.json({ anio, base: "USD", meses: await historialTiposCambio(anio) });
    } catch (error) {
        console.error("No se pudo entregar el historial de tipos de cambio:", error);
        res.status(500).json({ mensaje: "No se pudo cargar el historial de tipos de cambio" });
    }
});

async function historialTiposCambio(anio) {
    const r = await pool.query(
        `SELECT to_char(mes, 'YYYY-MM') AS mes, moneda, tasa, fuente, fecha_fuente, guardado_en
         FROM public.tipo_cambio_mes WHERE mes >= $1::date AND mes < $2::date ORDER BY mes, moneda`,
        [anio + "-01-01", (anio + 1) + "-01-01"]);
    const meses = new Map();
    r.rows.forEach(f => {
        if (!meses.has(f.mes)) meses.set(f.mes, { mes: f.mes, tasas: { USD: 1 }, detalle: [] });
        meses.get(f.mes).tasas[f.moneda] = Number(f.tasa);
        meses.get(f.mes).detalle.push({ ...f, tasa: Number(f.tasa) });
    });
    return [...meses.values()];
}

// ---------- CAPAS COMO API (solo lectura, mismo token que el resto) ----------
// ?moneda=COP convierte los grupos de ahorro con el tipo de cambio guardado en MIDAS
async function monedaPedida(req) {
    const codigo = String(req.query.moneda || "USD").toUpperCase();
    if (codigo === "USD") return null;
    const r = await pool.query("SELECT tasa FROM public.tipo_cambio WHERE moneda = $1", [codigo]);
    if (!r.rowCount) throw Object.assign(new Error("Moneda no disponible: " + codigo), { estado: 400 });
    return { codigo, tasa: Number(r.rows[0].tasa) };
}

function rutaCapa(construir) {
    return async (req, res) => {
        try {
            const [resumen, moneda] = await Promise.all([obtenerResumenDashboard(), monedaPedida(req)]);
            res.set("Cache-Control", "private, max-age=0, must-revalidate");
            res.json(construir(resumen.metricas, moneda, req));
        } catch (error) {
            if (error.estado) return res.status(error.estado).json({ mensaje: error.message });
            console.error("No se pudo consultar la capa:", error);
            res.status(500).json({ mensaje: "No se pudo consultar la capa" });
        }
    };
}

app.get("/api/capas", verificarToken, (req, res) => res.json({ niveles: NIVELES }));
app.get("/api/capas/global", verificarToken, rutaCapa((metricas, moneda) => capaGlobal(metricas, moneda)));
app.get("/api/capas/iniciativa", verificarToken, rutaCapa((metricas, moneda) => capaIniciativa(metricas, moneda)));
app.get("/api/capas/iniciativa/:proyectoId", verificarToken, rutaCapa((metricas, moneda, req) => {
    const datos = capaIniciativa(metricas, moneda, req.params.proyectoId);
    if (!datos.iniciativas.length) throw Object.assign(new Error("La iniciativa no tiene métricas activas"), { estado: 404 });
    return { ...datos, iniciativa: datos.iniciativas[0], iniciativas: undefined };
}));

// ---------- API DE INFORMES (solo lectura): totales mensuales y anuales, iniciativas, ejecuciones y tipos de cambio ----------
const informes = crearInformes({ detalleEjecuciones, tasaDelMes, historialTiposCambio });
app.use("/api/informes", verificarToken, informes.router);

app.get("/dashboard/resumen", verificarToken, async (req, res) => {
    try {
        const resumen = await obtenerResumenDashboard();
        res.set("Cache-Control", "private, max-age=0, must-revalidate");
        res.json(resumen);
    } catch (error) {
        console.error("No se pudo generar el resumen del dashboard:", error);
        res.status(500).json({ mensaje: "No se pudo cargar el resumen" });
    }
});

// Detalle por ejecución (solo en el Resumen): lo que PRISMA entregó en GET /api/v1/ejecuciones.
// El detalle se conserva el mes en curso; un mes ya cerrado muestra su resultado guardado (prisma_ejecucion_cierre).
const ESTATUS_EJECUCION = ["EXITOSA", "FALLIDA", "PARCIAL", "CANCELADA", "TIMEOUT"];
const FILAS_POR_PAGINA_EJECUCIONES = 50;

// Lee ?mes=AAAA-MM, ?iniciativa=CÓDIGO, ?estatus= y ?pagina= (los usan el Resumen y la API de informes)
function filtrosEjecuciones(query) {
    const mesActual = primerDiaMes(diaPrisma(new Date()), 0).slice(0, 7);
    return {
        mes: /^\d{4}-(0[1-9]|1[0-2])$/.test(String(query.mes || "")) ? String(query.mes) : mesActual,
        codigo: query.iniciativa ? String(query.iniciativa).slice(0, 40).toUpperCase() : null,
        estatus: ESTATUS_EJECUCION.includes(String(query.estatus || "").toUpperCase()) ? String(query.estatus).toUpperCase() : null,
        pagina: Math.max(1, Number.parseInt(query.pagina, 10) || 1)
    };
}

// Cálculo de cada ejecución, como en la planilla:
//   1 caso a mano:  tarda el tiempo manual por caso (PRISMA) y cuesta ese tiempo × el costo de la hora hombre;
//   la ejecución:   resuelve sus casos en lo que tardó y no cuesta;
//   resultado:      tiempo ahorrado = casos × tiempo manual por caso − lo que tardó la ejecución (solo las exitosas);
//                   ahorro = horas ahorradas × costo de la hora hombre.
const VARIABLE_COSTO_HORA = "costo_hora_hombre_usd";

function planillaEjecucion({ exitosa, casos, segundos, minutosCaso, costoHora }) {
    const minutosEjecucion = segundos === null || segundos === undefined ? null : Number(segundos) / 60;
    const minutosAMano = minutosCaso === null || casos === null ? null : minutosCaso * casos;
    const minutosAhorrados = minutosAMano === null ? null : exitosa ? minutosAMano - (minutosEjecucion || 0) : 0;
    return {
        minutos_caso_a_mano: minutosCaso,
        costo_caso_a_mano: minutosCaso === null || costoHora === null ? null : minutosCaso / 60 * costoHora,
        casos,
        minutos_ejecucion: minutosEjecucion,
        minutos_a_mano: minutosAMano,
        costo_a_mano: minutosAMano === null || costoHora === null ? null : minutosAMano / 60 * costoHora,
        minutos_ahorrados: minutosAhorrados,
        ahorro: minutosAhorrados === null || costoHora === null ? null : minutosAhorrados / 60 * costoHora,
        costo_hora: costoHora
    };
}

// Solo las iniciativas con al menos una métrica activa: sin métricas, sus ejecuciones no aparecen en MIDAS
// (ni en el Detalle por ejecución ni en los informes). Al crear su primera métrica, aparecen solas.
const CON_METRICAS = `(SELECT upper(i.codigo) FROM public.prisma_iniciativa i
    WHERE EXISTS (SELECT 1 FROM public.metrica m WHERE m.proyecto_id = i.proyecto_id AND m.estado = 'activa'))`;

// Detalle por ejecución de un mes. Con todas=true entrega todas las filas, sin paginar (para informes).
async function detalleEjecuciones({ mes, codigo = null, estatus = null, pagina = 1, todas = false }) {
    const mesActual = primerDiaMes(diaPrisma(new Date()), 0).slice(0, 7);
    if (todas) pagina = 1;
    const inicio = mes + "-01";
    const fin = primerDiaMes(inicio, 1);

    // Filtros comunes del detalle: $1 inicio, $2 fin, $3 código, $4 estatus
    const filtro = `e.dia >= $1::date AND e.dia < $2::date AND upper(e.codigo) IN ${CON_METRICAS}
        AND ($3::text IS NULL OR upper(e.codigo) = $3) AND ($4::text IS NULL OR e.estatus = $4)`;
    const params = [inicio, fin, codigo, estatus];

    const [iniciativas, porIniciativa, cierres, filas, cuenta, meses, ultimaLectura, resumen, ultimosMeses, porDia, costosHora] = await Promise.all([
        pool.query(`SELECT upper(codigo) AS codigo, nombre, pais, proyecto_id, fecha_implementacion::text AS implementada,
                           detalle -> 'parametros' AS parametros, detalle -> 'hh_estimadas' AS hh_estimadas,
                           detalle -> 'datos_reales' AS datos_reales, detalle -> 'multa' AS multa, detalle -> 'tecnologias' AS tecnologias,
                           detalle ->> 'estado' AS estado_prisma, detalle ->> 'tipo' AS tipo, detalle ->> 'torre' AS torre
                    FROM public.prisma_iniciativa WHERE fuera_de_alcance_en IS NULL AND upper(codigo) IN ${CON_METRICAS} ORDER BY codigo`),
        pool.query(`SELECT upper(e.codigo) AS codigo, COUNT(*)::int AS total,
                           COUNT(*) FILTER (WHERE e.estatus = 'EXITOSA')::int AS exitosas,
                           COUNT(*) FILTER (WHERE e.estatus = 'FALLIDA')::int AS fallidas,
                           COUNT(*) FILTER (WHERE e.estatus = 'PARCIAL')::int AS parciales,
                           COUNT(*) FILTER (WHERE e.estatus = 'CANCELADA')::int AS canceladas,
                           COUNT(*) FILTER (WHERE e.estatus = 'TIMEOUT')::int AS timeout,
                           SUM(e.cantidad)::float AS cantidad, SUM(e.tiempo_ejecucion)::float AS duracion_total,
                           SUM(e.cantidad) FILTER (WHERE e.estatus = 'EXITOSA')::float AS cantidad_exitosas,
                           SUM(e.tiempo_ejecucion) FILTER (WHERE e.estatus = 'EXITOSA')::float AS duracion_exitosas,
                           MAX(e.fecha_ejecucion) AS ultima_ejecucion
                    FROM public.prisma_ejecucion e WHERE ${filtro} GROUP BY 1`, params),
        pool.query(`SELECT upper(codigo) AS codigo, total, exitosas, fallidas, parciales, canceladas, timeout,
                           cantidad::float AS cantidad, duracion_total, ultima_ejecucion, dias_leidos, cerrado_en,
                           cantidad_exitosas::float AS cantidad_exitosas_guardada, duracion_exitosas AS duracion_exitosas_guardada
                    FROM public.prisma_ejecucion_cierre
                    WHERE mes = $1::date AND upper(codigo) IN ${CON_METRICAS} AND ($2::text IS NULL OR upper(codigo) = $2)`, [inicio, codigo]),
        pool.query(`SELECT upper(e.codigo) AS codigo, e.fecha_ejecucion, e.fecha_recepcion, e.tiempo_ejecucion,
                           e.estatus, e.cantidad::float AS cantidad, e.detalle
                    FROM public.prisma_ejecucion e WHERE ${filtro}
                    ORDER BY e.fecha_ejecucion DESC NULLS LAST, e.id DESC
                    LIMIT ${todas ? "ALL" : FILAS_POR_PAGINA_EJECUCIONES} OFFSET $5`, [...params, (pagina - 1) * FILAS_POR_PAGINA_EJECUCIONES]),
        pool.query(`SELECT COUNT(*)::int AS n FROM public.prisma_ejecucion e WHERE ${filtro}`, params),
        pool.query(`SELECT to_char(mes, 'YYYY-MM') AS mes FROM (
                        SELECT date_trunc('month', dia) AS mes FROM public.prisma_ejecucion_lote
                        UNION SELECT mes FROM public.prisma_ejecucion_cierre) m ORDER BY 1 DESC`),
        pool.query(`SELECT MAX(leido_en) AS leido_en FROM public.prisma_ejecucion_lote`),
        obtenerResumenDashboard().catch(error => {
            console.error("No se pudo calcular el ahorro de las ejecuciones:", error.message);
            return null;
        }),
        // Último mes con ejecuciones de cada iniciativa: para las que no corrieron en el mes consultado
        pool.query(`SELECT codigo, to_char(MAX(mes), 'YYYY-MM') AS mes FROM (
                        SELECT upper(codigo) AS codigo, mes FROM public.prisma_ejecucion_cierre WHERE total > 0
                        UNION ALL SELECT upper(codigo), date_trunc('month', dia)::date FROM public.prisma_ejecucion) m
                    GROUP BY codigo`),
        // Ejecuciones de cada día del mes (con los mismos filtros): actividad diaria de una iniciativa
        pool.query(`SELECT to_char(e.dia, 'YYYY-MM-DD') AS dia, COUNT(*)::int AS total,
                           COUNT(*) FILTER (WHERE e.estatus = 'EXITOSA')::int AS exitosas
                    FROM public.prisma_ejecucion e WHERE ${filtro} GROUP BY 1 ORDER BY 1`, params),
        // Costo de la hora hombre (variable personalizada, en USD): la del proyecto y, si no hay, la general
        pool.query(`SELECT proyecto_id, valor::float AS valor FROM public.variables
                    WHERE habilitada AND lower(nombre) = $1 ORDER BY (pais_codigo IS NULL) DESC, id DESC`, [VARIABLE_COSTO_HORA])
    ]);

    const nombres = new Map(iniciativas.rows.map(i => [i.codigo, i]));
    const costoHoraDe = proyectoId => {
        const propia = costosHora.rows.find(c => c.proyecto_id !== null && c.proyecto_id === proyectoId);
        const general = costosHora.rows.find(c => c.proyecto_id === null);
        return (propia || general)?.valor ?? null;
    };
    const conNombre = fila => ({
        ...fila,
        nombre: nombres.get(fila.codigo)?.nombre || null,
        pais: nombres.get(fila.codigo)?.pais || null,
        proyecto_id: nombres.get(fila.codigo)?.proyecto_id || null
    });
    // Valores mensuales de las métricas de nivel 2: solo para lo "generado" de cada iniciativa (informes)
    const valoresIniciativa = resumen ? valoresPorIniciativa(resumen.metricas) : new Map();
    const diasMes = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).getUTCDate();
    // Días completos del mes en curso (hasta el inicio de hoy, como el Detalle global)
    const diasTranscurridos = mes === mesActual ? Number(diaPrisma(new Date()).slice(8, 10)) - 1 : diasMes;
    const DIAS_POR_MES = 365.25 / 12;
    const finConteo = Math.min(Date.parse(fin), Date.parse(diaPrisma(new Date())));
    const mesesEnOperacionDelMes = implementada => {
        const desde = Math.max(Date.parse(inicio), implementada ? Date.parse(implementada) : -Infinity);
        return Math.max(0, finConteo - desde) / 86400000 / DIAS_POR_MES;
    };

    // Por iniciativa: lo del detalle y, si el mes ya cerró, su resultado guardado
    const resumenPorCodigo = new Map();
    const sumar = (fila, origen) => {
        const previo = resumenPorCodigo.get(fila.codigo);
        if (!previo) { resumenPorCodigo.set(fila.codigo, { ...fila, origen }); return; }
        ["total", "exitosas", "fallidas", "parciales", "canceladas", "timeout"].forEach(k => { previo[k] += fila[k]; });
        previo.cantidad = previo.cantidad === null && fila.cantidad === null ? null : (previo.cantidad || 0) + (fila.cantidad || 0);
        previo.cantidad_exitosas = previo.cantidad_exitosas === null && fila.cantidad_exitosas === null ? null
            : (previo.cantidad_exitosas || 0) + (fila.cantidad_exitosas || 0);
        previo.duracion_total = (previo.duracion_total || 0) + (fila.duracion_total || 0);
        previo.duracion_exitosas = previo.duracion_exitosas === null && fila.duracion_exitosas === null ? null
            : (previo.duracion_exitosas || 0) + (fila.duracion_exitosas || 0);
        if (fila.ultima_ejecucion && (!previo.ultima_ejecucion || fila.ultima_ejecucion > previo.ultima_ejecucion)) {
            previo.ultima_ejecucion = fila.ultima_ejecucion;
        }
        previo.origen = "ambos";
    };
    // El estatus filtra el detalle; el cierre se muestra completo solo sin filtro de estatus
    // El cierre guarda los casos y la duración de las exitosas; los cierres anteriores a eso se estiman
    // en proporción a las ejecuciones exitosas (igual que las variables de métricas)
    const proporcion = (v, f) => v === null || !f.total ? null : v * f.exitosas / f.total;
    if (!estatus) cierres.rows.forEach(f => sumar({
        ...f,
        cantidad_exitosas: f.cantidad_exitosas_guardada ?? proporcion(f.cantidad, f),
        duracion_exitosas: f.duracion_exitosas_guardada ?? proporcion(f.duracion_total, f)
    }, "cierre"));
    porIniciativa.rows.forEach(f => sumar(f, "detalle"));
    // Resultado del mes de cada iniciativa: la suma del cálculo de sus ejecuciones exitosas (la misma planilla de cada fila,
    // y lo mismo que dan las variables api_minutos_ahorrados / api_horas_ahorradas en una métrica)
    const iniciativasMes = [...resumenPorCodigo.values()].map(f => {
        const ini = nombres.get(f.codigo);
        const p = planillaEjecucion({
            exitosa: f.exitosas > 0,
            casos: f.exitosas > 0 ? f.cantidad_exitosas ?? null : 0,
            segundos: f.exitosas > 0 ? f.duracion_exitosas ?? 0 : 0,
            minutosCaso: minutosManualPorCaso(ini?.parametros),
            costoHora: costoHoraDe(ini?.proyecto_id)
        });
        return {
            ...conNombre(f),
            duracion_promedio: f.total > 0 && f.duracion_total !== null ? f.duracion_total / f.total : null,
            planilla: p,
            ahorro: p.ahorro,
            horas: p.minutos_ahorrados === null ? null : p.minutos_ahorrados / 60,
            minutos: p.minutos_ahorrados,
            minutos_por_caso: p.minutos_caso_a_mano
        };
    }).sort((a, b) => (b.ahorro ?? -1) - (a.ahorro ?? -1) || b.total - a.total || a.codigo.localeCompare(b.codigo));

    // Una iniciativa con métrica activa siempre aparece en el detalle, haya corrido o no: sin ejecuciones sale con ceros
    // y con lo que su métrica genera en el mes (nunca se inventan ejecuciones). Con filtro de estatus o de otra iniciativa no se agrega.
    if (!estatus) {
        iniciativas.rows.forEach(i => {
            if (resumenPorCodigo.has(i.codigo) || (codigo && i.codigo !== codigo)) return;
            const v = (i.proyecto_id === null ? null : valoresIniciativa.get(String(i.proyecto_id))) || {};
            if (v.ahorro_mensual == null && v.horas_mensual == null) return;
            const meses = mesesEnOperacionDelMes(i.implementada);
            const generar = mensual => mensual === null || mensual === undefined ? null : mensual * meses;
            const horas = generar(v.horas_mensual);
            iniciativasMes.push({
                ...conNombre({ codigo: i.codigo }),
                total: 0, exitosas: 0, fallidas: 0, parciales: 0, canceladas: 0, timeout: 0,
                cantidad: null, cantidad_exitosas: null, duracion_total: null, duracion_exitosas: null, ultima_ejecucion: null,
                duracion_promedio: null, planilla: null, origen: "metrica", sin_ejecuciones: true,
                ahorro: generar(v.ahorro_mensual), horas, minutos: horas === null ? null : horas * 60, minutos_por_caso: null
            });
        });
        iniciativasMes.sort((a, b) => (b.ahorro ?? -1) - (a.ahorro ?? -1) || b.total - a.total || a.codigo.localeCompare(b.codigo));
    }

    const totales = iniciativasMes.reduce((t, f) => {
        ["total", "exitosas", "fallidas", "parciales", "canceladas", "timeout"].forEach(k => { t[k] += f[k]; });
        if (f.cantidad !== null) t.cantidad = (t.cantidad || 0) + f.cantidad;
        t.duracion_total += f.duracion_total || 0;
        if (f.ultima_ejecucion && (!t.ultima_ejecucion || f.ultima_ejecucion > t.ultima_ejecucion)) t.ultima_ejecucion = f.ultima_ejecucion;
        if (f.ahorro === null) t.ahorro_sin_dato++;
        else t.ahorro = (t.ahorro || 0) + f.ahorro;
        if (f.horas !== null) t.horas = (t.horas || 0) + f.horas;
        if (f.minutos !== null) t.minutos = (t.minutos || 0) + f.minutos;
        if (f.cantidad_exitosas !== null) t.cantidad_exitosas = (t.cantidad_exitosas || 0) + f.cantidad_exitosas;
        return t;
    }, { total: 0, exitosas: 0, fallidas: 0, parciales: 0, canceladas: 0, timeout: 0, cantidad: null, duracion_total: 0, ultima_ejecucion: null,
        ahorro: null, ahorro_sin_dato: 0, horas: null, minutos: null, cantidad_exitosas: null });
    totales.duracion_promedio = totales.total > 0 ? totales.duracion_total / totales.total : null;

    // Lo que cada iniciativa generó en el mes (valor mensual x meses en operación del mes), haya corrido o no:
    // es lo que suma el Detalle global y la base de los informes mensuales y anuales
    const ejecucionesPorCodigo = new Map(iniciativasMes.map(f => [f.codigo, f]));
    const generadoPorIniciativa = iniciativas.rows.map(i => {
        const v = (i.proyecto_id === null ? null : valoresIniciativa.get(String(i.proyecto_id))) || {};
        const meses = mesesEnOperacionDelMes(i.implementada);
        const e = ejecucionesPorCodigo.get(i.codigo);
        const generar = mensual => mensual === null || mensual === undefined ? null : mensual * meses;
        return {
            codigo: i.codigo, nombre: i.nombre, pais: i.pais, proyecto_id: i.proyecto_id, implementada: i.implementada,
            meses_en_operacion: meses,
            ahorro_mensual: v.ahorro_mensual ?? null,
            ahorro: generar(v.ahorro_mensual),
            horas_mensual: v.horas_mensual ?? null,
            horas: generar(v.horas_mensual),
            minutos: e ? e.minutos : null,
            ejecuciones: e ? e.total : 0,
            exitosas: e ? e.exitosas : 0,
            cantidad: e ? e.cantidad : null
        };
    });

    const mesesDisponibles = [...new Set([mesActual, ...meses.rows.map(m => m.mes)])].sort().reverse();
    return {
        mes,
        mes_actual: mesActual,
        cerrado: cierres.rowCount > 0,
        cerrado_en: cierres.rows.reduce((max, c) => !max || c.cerrado_en > max ? c.cerrado_en : max, null),
        ultima_lectura: ultimaLectura.rows[0].leido_en,
        meses: mesesDisponibles,
        iniciativas: iniciativas.rows.map(i => ({ codigo: i.codigo, nombre: i.nombre })),
        totales,
        por_iniciativa: iniciativasMes,
        dias_mes: diasMes,
        dias_transcurridos: diasTranscurridos,
        ultimo_mes_por_iniciativa: Object.fromEntries(ultimosMeses.rows.map(f => [f.codigo, f.mes])),
        por_dia: porDia.rows,
        ejecuciones: filas.rows.map(fila => {
            const exitosa = fila.estatus === "EXITOSA";
            const p = planillaEjecucion({
                exitosa,
                casos: fila.cantidad === null || fila.cantidad === undefined ? null : Number(fila.cantidad),
                segundos: fila.tiempo_ejecucion,
                minutosCaso: minutosManualPorCaso(nombres.get(fila.codigo)?.parametros),
                costoHora: costoHoraDe(nombres.get(fila.codigo)?.proyecto_id)
            });
            return {
                ...conNombre(fila),
                ahorro: p.ahorro,
                horas: p.minutos_ahorrados === null ? null : p.minutos_ahorrados / 60,
                minutos: p.minutos_ahorrados,
                ahorro_por_caso: p.ahorro === null ? null : exitosa && fila.cantidad ? p.ahorro / fila.cantidad : 0,
                planilla: p
            };
        }),
        generado_por_iniciativa: generadoPorIniciativa,
        // Ficha de cada iniciativa con métrica (lo que PRISMA informa de ella), para el detalle de la ejecución
        fichas_iniciativa: Object.fromEntries(iniciativas.rows.map(i => {
            const p = i.parametros || {}, d = i.datos_reales || {}, hh = i.hh_estimadas || {};
            return [i.codigo, {
                nombre: i.nombre, pais: i.pais, estado: i.estado_prisma || null, tipo: i.tipo || null, torre: i.torre || null,
                tecnologias: Array.isArray(i.tecnologias) ? i.tecnologias : [], implementada: i.implementada || null,
                metodologia: d.metodologia || null, unidad_volumen: p.unidad_volumen || null,
                tiempo_manual_min: p.tiempo_manual_min ?? null, tiempo_manual_max: p.tiempo_manual_max ?? null,
                tiempo_manual_promedio: p.tiempo_manual_promedio ?? null, volumen_mensual: p.volumen_mensual ?? null,
                porcentaje_automatizacion: p.porcentaje_automatizacion ?? null,
                hh_estimadas: hh.valor ?? null, hh_origen: hh.origen || null,
                universo: d.universo_elementos ?? null, automatizados: d.elementos_automatizados ?? null, cobertura_pct: d.cobertura_pct ?? null,
                tiene_multa: i.multa && typeof i.multa.aplica === "boolean" ? i.multa.aplica : null
            }];
        })),
        // Métricas activas de cada iniciativa (nivel iniciativa y global): el Detalle por ejecución siempre las refleja,
        // lleguen o no ejecuciones. No son ejecuciones: la pantalla las marca como métrica.
        metricas_por_iniciativa: (resumen ? resumen.metricas : [])
            .filter(m => Number(m.capa) === 2 || Number(m.capa) === 3)
            .map(m => ({ m, ini: iniciativas.rows.find(i => i.proyecto_id !== null && i.proyecto_id === m.proyecto_id) }))
            .filter(x => x.ini && (!codigo || x.ini.codigo === codigo))
            .map(({ m, ini }) => ({
                id: m.id, codigo: ini.codigo, nombre_iniciativa: ini.nombre, metrica: m.nombre, capa: Number(m.capa),
                grupo: m.grupo_global_nombre || null, descripcion: m.descripcion || null,
                categoria: categoriaDe(m.grupo_global_nombre, m.nombre, m.grupo_global_descripcion, m.descripcion)?.clave || null,
                valor: m.error || m.valor === null || m.valor === undefined ? null : Number(m.valor),
                error: m.error || null
            })),
        pagina,
        total_filas: cuenta.rows[0].n,
        total_paginas: todas ? 1 : Math.max(1, Math.ceil(cuenta.rows[0].n / FILAS_POR_PAGINA_EJECUCIONES))
    };
}

app.get("/dashboard/ejecuciones", verificarToken, async (req, res) => {
    try {
        const datos = await detalleEjecuciones(filtrosEjecuciones(req.query));
        delete datos.generado_por_iniciativa; // el Resumen no lo usa
        res.json(datos);
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "No se pudo leer el detalle de ejecuciones" });
    }
});

app.get("/dashboard/horas-ahorradas-acumuladas", verificarToken, async (req, res) => {
    try {
        if (cacheHorasAhorradasAcumuladas && Date.now() - cacheHorasAhorradasAcumuladas.creadoEn < TIEMPO_CACHE_RESUMEN_MS) {
            res.set("Cache-Control", "private, max-age=0, must-revalidate");
            return res.json(cacheHorasAhorradasAcumuladas.datos);
        }
        const datos = await Promise.race([
            obtenerHorasAhorradasMensualesAcumuladas().catch(error => {
                console.error("No se pudo obtener horas ahorradas acumuladas:", error);
                return { disponible: false, motivo: "No se pudo calcular la serie mensual.", meses: [] };
            }),
            new Promise(resolve => setTimeout(() => resolve({
                disponible: false,
                motivo: "Tiempo de espera agotado al calcular horas ahorradas.",
                meses: []
            }), 8000))
        ]);
        cacheHorasAhorradasAcumuladas = { creadoEn: Date.now(), datos };
        res.set("Cache-Control", "private, max-age=0, must-revalidate");
        res.json(datos);
    } catch (error) {
        console.error("No se pudo generar horas ahorradas acumuladas:", error);
        res.status(500).json({ disponible: false, motivo: "No se pudo cargar las horas ahorradas.", meses: [] });
    }
});

// Suma, por grupo, lo que valen sus métricas al cierre del período (acumulado). Un grupo sin ninguna métrica calculable queda con metricas = 0
async function acumuladosPorGrupo(rango, metricas, grupos, proyectosIds) {
    const contextos = await cargarContextos(proyectosIds, rango);
    const valores = new Map(grupos.map(grupo => [grupo.id, { valor: 0, metricas: 0, errores: 0 }]));
    metricas.forEach(metrica => {
        const acumulado = valores.get(metrica.grupo_global_id);
        const contexto = contextos.get(metrica.proyecto_id);
        if (!contexto) { acumulado.errores++; return; }
        try {
            acumulado.valor += evaluar(metrica.ecuacion, contexto).valor;
            acumulado.metricas++;
        } catch (error) {
            if (!(error instanceof ErrorEcuacion)) throw error;
            acumulado.errores++;
        }
    });
    return valores;
}

const rangoDelMes = clave => {
    const [anio, mes] = clave.split("-").map(Number);
    return {
        inicio: new Date(Date.UTC(anio, mes - 1, 1)).toISOString().slice(0, 10),
        finExclusivo: new Date(Date.UTC(anio, mes, 1)).toISOString().slice(0, 10)
    };
};

// ---------- DETALLE ANUAL (nivel 4) ----------
// Las métricas del Detalle global (3) y las propias del anual (4), agrupadas: de cada una sale lo que generó cada mes

async function metricasYGruposAnuales() {
    const r = await pool.query(
        `SELECT m.id, m.ecuacion, m.proyecto_id, m.grupo_global_id, g.nombre AS grupo_global_nombre
         FROM public.metrica m
         JOIN public.grupo_metrica_global g ON g.id = m.grupo_global_id
         WHERE m.estado = 'activa' AND m.tipo_resultado = 'global' AND m.capa IN (3, 4)
         ORDER BY lower(g.nombre), g.id, m.id`);
    const metricas = r.rows;
    const grupos = [...new Map(metricas.map(m => [m.grupo_global_id, { id: m.grupo_global_id, nombre: m.grupo_global_nombre }])).values()];
    return { metricas, grupos, proyectosIds: [...new Set(metricas.map(m => m.proyecto_id).filter(Number.isInteger))] };
}

// Lo que generó cada grupo en un mes: acumulado al cierre menos acumulado al cierre del mes anterior (null si no se pudo calcular)
async function generadoPorGrupoEnElMes(mes, datos) {
    const [actual, anterior] = [mes, detalleAnual.mesAnterior(mes)].map(clave => acumuladosPorGrupo(rangoDelMes(clave), datos.metricas, datos.grupos, datos.proyectosIds));
    const [fin, inicio] = await Promise.all([actual, anterior]);
    return new Map(datos.grupos.map(grupo => {
        const a = fin.get(grupo.id), b = inicio.get(grupo.id);
        const completo = a.metricas > 0 && a.errores === 0 && b.errores === 0;
        return [grupo.id, { nombre: grupo.nombre, metricas: a.metricas, valor: completo ? detalleAnual.generadoEnElMes(a.valor, b.valor) : null }];
    }));
}

// Guarda el resultado de cada mes que ya terminó y aún no está guardado. Se repite sin riesgo: lo guardado no se toca
let cierreAnualEnCurso = null;
function cerrarMesesAnuales() {
    if (!cierreAnualEnCurso) {
        cierreAnualEnCurso = (async () => {
            const mesActual = mesDe(relojFechas.ahora()).slice(0, 7);
            const guardados = new Set((await pool.query("SELECT DISTINCT to_char(mes, 'YYYY-MM') AS mes FROM public.detalle_anual_mes")).rows.map(f => f.mes));
            const pendientes = detalleAnual.mesesPorCerrar(guardados, mesActual);
            if (!pendientes.length) return 0;
            const datos = await metricasYGruposAnuales();
            if (!datos.grupos.length) return 0;
            for (const mes of pendientes) {
                const valores = await generadoPorGrupoEnElMes(mes, datos);
                const cliente = await pool.connect();
                try {
                    await cliente.query("BEGIN");
                    for (const [grupoId, v] of valores) {
                        if (!v.metricas) continue;
                        await cliente.query(
                            `INSERT INTO public.detalle_anual_mes (mes, grupo_id, grupo_nombre, valor, metricas)
                             VALUES ($1::date, $2, $3, $4, $5) ON CONFLICT (mes, grupo_id) DO NOTHING`,
                            [mes + "-01", grupoId, v.nombre, v.valor, v.metricas]);
                    }
                    await cliente.query("COMMIT");
                } catch (error) {
                    await cliente.query("ROLLBACK");
                    throw error;
                } finally {
                    cliente.release();
                }
            }
            registrarLogSistema({ nivel: "info", origen: "detalle_anual", accion: "cierre_mensual", mensaje: "Meses pasados al Detalle anual: " + pendientes.join(", ") });
            return pendientes.length;
        })().finally(() => { cierreAnualEnCurso = null; });
    }
    return cierreAnualEnCurso;
}

async function obtenerDetalleAnual(anioPedido, codigoMoneda) {
    const mesActual = mesDe(relojFechas.ahora()).slice(0, 7);
    await cerrarMesesAnuales();
    const anios = (await pool.query("SELECT DISTINCT EXTRACT(YEAR FROM mes)::int AS anio FROM public.detalle_anual_mes")).rows.map(f => f.anio);
    const anioActual = Number(mesActual.slice(0, 4));
    const disponibles = [...new Set([anioActual, ...anios])].sort((a, b) => b - a);
    const anio = anioPedido === undefined || anioPedido === "" ? anioActual : Number(anioPedido);
    if (!disponibles.includes(anio)) throw Object.assign(new Error("Ese año no tiene detalle anual."), { estado: 400 });

    const cierres = (await pool.query(
        `SELECT to_char(mes, 'YYYY-MM') AS mes, grupo_id, grupo_nombre, valor FROM public.detalle_anual_mes
         WHERE mes >= $1::date AND mes < $2::date`, [anio + "-01-01", (anio + 1) + "-01-01"])).rows;
    let enCurso = null;
    if (mesActual.startsWith(anio + "-")) {
        const datos = await metricasYGruposAnuales();
        enCurso = datos.grupos.length ? await generadoPorGrupoEnElMes(mesActual, datos) : new Map();
        enCurso = new Map([...enCurso].filter(([, v]) => v.metricas > 0));
    }
    const tasas = new Map();
    for (let mes = 1; mes <= 12; mes++) {
        const clave = anio + "-" + String(mes).padStart(2, "0");
        if (clave <= mesActual) tasas.set(clave, (await tasaDelMes(codigoMoneda, clave)).tasa);
    }
    return {
        ...detalleAnual.armarDetalleAnual({ anio, mesActual, cierres, enCurso, tasaDeMes: mes => tasas.get(mes) ?? 1 }),
        moneda: codigoMoneda,
        anios_disponibles: disponibles,
        mes_actual: mesActual
    };
}

async function entregarDetalleAnual(req, res) {
    try {
        const moneda = String(req.query.moneda || "USD").toUpperCase();
        if (!/^[A-Z]{3}$/.test(moneda)) return res.status(400).json({ mensaje: "Moneda inválida." });
        res.set("Cache-Control", "private, max-age=0, must-revalidate");
        res.json(await obtenerDetalleAnual(req.query.anio, moneda));
    } catch (error) {
        if (error.estado) return res.status(error.estado).json({ mensaje: error.message });
        console.error("No se pudo generar el detalle anual:", error);
        res.status(500).json({ mensaje: "No se pudo cargar el detalle anual." });
    }
}
app.get("/dashboard/detalle-anual", verificarToken, entregarDetalleAnual);
app.get("/api/capas/anual", verificarToken, entregarDetalleAnual);

// Evolución mensual de los grupos: los N meses que terminan en "hasta" (nunca en el futuro),
// siempre en orden, más el mes anterior al primero para calcular la variación.
// Con ?capa=2 o ?capa=3 usa solo las métricas de ese nivel de detalle.
app.get("/dashboard/evolucion-mensual", verificarToken, async (req, res) => {
    const texto = String(req.query.hasta ?? "");
    const cantidad = req.query.meses === undefined ? 6 : Number(req.query.meses);
    const nivel = req.query.capa === undefined || req.query.capa === "" ? null : Number(req.query.capa);
    const coincide = /^(\d{4})-(\d{2})$/.exec(texto);
    const hoy = new Date();
    const mesActual = hoy.getFullYear() * 12 + hoy.getMonth();
    if (!coincide || Number(coincide[2]) < 1 || Number(coincide[2]) > 12) {
        return res.status(400).json({ mensaje: "Elige hasta qué mes consultar." });
    }
    const hasta = Number(coincide[1]) * 12 + Number(coincide[2]) - 1;
    if (hasta > mesActual) return res.status(400).json({ mensaje: "No se puede consultar un mes que todavía no llega." });
    if (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > 12) {
        return res.status(400).json({ mensaje: "Elige entre 1 y 12 meses." });
    }
    if (nivel !== null && nivel !== 2 && nivel !== 3 && nivel !== 4) return res.status(400).json({ mensaje: "Nivel de detalle inválido." });
    // Con ?moneda=COP los grupos de ahorro se convierten con la tasa de cada mes (la guardada ese mes), no con la de hoy
    const codigoMoneda = String(req.query.moneda || "USD").toUpperCase();
    if (!/^[A-Z]{3}$/.test(codigoMoneda)) return res.status(400).json({ mensaje: "Moneda inválida." });

    // Del más antiguo al más reciente; el primero solo sirve de base para la variación
    const periodos = [];
    for (let indice = hasta - cantidad; indice <= hasta; indice++) {
        periodos.push({ anio: Math.floor(indice / 12), mes: indice % 12 + 1 });
    }

    try {
        const resultadoMetricas = await pool.query(
            `SELECT m.id, m.nombre, m.ecuacion, m.proyecto_id, m.grupo_global_id,
                    g.nombre AS grupo_global_nombre, g.descripcion AS grupo_global_descripcion
             FROM public.metrica m
             JOIN public.grupo_metrica_global g ON g.id = m.grupo_global_id
             WHERE m.estado = 'activa'
               AND m.tipo_resultado = 'global'
               AND ($1::smallint IS NULL OR m.capa = $1)
             ORDER BY lower(g.nombre), g.id, lower(m.nombre), m.id`,
            [nivel]
        );
        const metricas = resultadoMetricas.rows;
        const grupos = [...new Map(metricas.map(metrica => [metrica.grupo_global_id, {
            id: metrica.grupo_global_id,
            nombre: metrica.grupo_global_nombre,
            descripcion: metrica.grupo_global_descripcion,
            metricas_asignadas: metricas.filter(item => item.grupo_global_id === metrica.grupo_global_id).length
        }])).values()];
        const proyectosIds = [...new Set(metricas.map(metrica => metrica.proyecto_id).filter(Number.isInteger))];

        const resultados = [];
        for (const periodo of periodos) {
            const rango = {
                inicio: new Date(Date.UTC(periodo.anio, periodo.mes - 1, 1)).toISOString().slice(0, 10),
                finExclusivo: new Date(Date.UTC(periodo.anio, periodo.mes, 1)).toISOString().slice(0, 10)
            };
            const cambio = await tasaDelMes(codigoMoneda, periodo.anio + "-" + String(periodo.mes).padStart(2, "0"));
            const valores = await acumuladosPorGrupo(rango, metricas, grupos, proyectosIds);
            resultados.push({
                ...periodo,
                tasa: cambio.tasa,
                tasa_fuente: cambio.fuente,
                valores: grupos.map(grupo => {
                    const v = valores.get(grupo.id);
                    const crudo = v.metricas ? v.valor : null;
                    return {
                        grupo_id: grupo.id,
                        valor: enMoneda(crudo, categoriaDe(grupo.nombre, grupo.descripcion), { tasa: cambio.tasa }),
                        metricas_calculadas: v.metricas,
                        metricas_con_error: v.errores
                    };
                })
            });
        }

        res.locals.mensajeLogSistema = "Evolución mensual hasta " + texto + " (" + cantidad + " meses)";
        res.set("Cache-Control", "private, max-age=0, must-revalidate");
        res.json({ hasta: texto, meses: cantidad, capa: nivel, moneda: codigoMoneda, grupos, base: resultados[0], resultados: resultados.slice(1) });
    } catch (error) {
        console.error("No se pudo generar la evolución mensual:", error);
        res.status(500).json({ mensaje: "No se pudo cargar la evolución mensual." });
    }
});

// Ver: cualquier usuario con sesión. Los borradores solo los ven los roles que pueden trabajar con ellos
// (el filtro se hace aquí, en el servidor; ocultarlos en pantalla no basta)
app.get("/calculos", verificarToken, async (req, res) => {
    try {
        const verBorradores = await permisos.tiene(req.user.rol, "metricas.borradores");
        const result = await pool.query(
            `SELECT m.id, m.nombre, m.nombre_tabla, m.proyecto_id, m.proyecto_nombre,
                    m.tipo_resultado, m.capa, m.grupo_global_id, g.nombre AS grupo_global_nombre,
                    g.descripcion AS grupo_global_descripcion, m.ecuacion, m.descripcion,
                    m.formato, m.estado, m.variables_usadas, m.creado_en, m.editado_en, m.enviada_en,
                    uc.nombre AS creado_por, um.nombre AS modificado_por
             FROM public.metrica m
             LEFT JOIN public.grupo_metrica_global g ON g.id = m.grupo_global_id
             LEFT JOIN public.usuarios uc ON uc.id = m.creado_por
             LEFT JOIN public.usuarios um ON um.id = m.modificado_por
             WHERE m.estado <> 'desactivada'
               AND ($1::boolean OR m.estado <> 'borrador')
             ORDER BY m.id`,
            [verBorradores]
        );
        res.json(result.rows);
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// Previsualizar: calcula sin guardar nada (para ver el resultado antes de guardar o enviar)
app.post("/calculos/previsualizar", verificarToken, requiere("metricas.borradores"), async (req, res) => {
    try {
        const proyecto = idValido((req.body || {}).proyecto_id);
        const ecuacion = textoLimpio((req.body || {}).ecuacion);
        if (proyecto === null) return res.status(400).json({ mensaje: "Elige un proyecto" });
        if (!ecuacion) return res.status(400).json({ mensaje: "Escribe la ecuación" });
        if (ecuacion.length > 500) return res.status(400).json({ mensaje: "La ecuación no puede superar 500 caracteres" });

        const r = await calcular(ecuacion, proyecto);
        res.json({ resultado: r.valor, detalle: r.detalle });
    } catch (error) {
        if (error instanceof ErrorEcuacion) return res.status(400).json({ mensaje: error.message });
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// Crear borrador: admin_super y admin
app.post("/calculos", verificarToken, requiere("metricas.borradores"), async (req, res) => {
    try {
        const d = await datosMetrica(req.body || {});
        if (d.error) return res.status(400).json({ mensaje: d.error });

        const result = await pool.query(
            `INSERT INTO public.metrica (nombre, nombre_tabla, ecuacion, descripcion, proyecto_id, proyecto_nombre,
                                        tipo_resultado, capa, grupo_global_id, estado, habilitada, creado_por)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'borrador', false, $10)
             RETURNING id`,
            [d.nombre, d.tabla, d.ecuacion, d.descripcion, d.proyecto, d.proyectoNom,
               d.tipoResultado, d.capa, d.grupoGlobal, req.user.id]
        );
        res.status(201).json(result.rows[0]);
    } catch (error) {
        if (error.code === "23505") {
            return res.status(409).json({ mensaje: "Ya existe una métrica con ese nombre en el proyecto, o esa tabla ya está en uso" });
        }
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// Editar: SOLO borradores
app.put("/calculos/:id", verificarToken, requiere("metricas.borradores"), async (req, res) => {
    try {
        const id = idValido(req.params.id);
        if (id === null) return res.status(400).json({ mensaje: "Id inválido" });

        const actual = await pool.query("SELECT estado FROM public.metrica WHERE id = $1", [id]);
        if (actual.rowCount === 0) return res.status(404).json({ mensaje: "Métrica no encontrada" });
        if (actual.rows[0].estado !== "borrador") {
            return res.status(409).json({ mensaje: "Una métrica enviada ya no se puede modificar" });
        }

        const d = await datosMetrica(req.body || {});
        if (d.error) return res.status(400).json({ mensaje: d.error });

        await pool.query(
            `UPDATE public.metrica
             SET nombre = $1, nombre_tabla = $2, ecuacion = $3, descripcion = $4,
                 proyecto_id = $5, proyecto_nombre = $6, tipo_resultado = $7, capa = $8, grupo_global_id = $9,
                 editado_en = NOW(), modificado_por = $10
             WHERE id = $11 AND estado = 'borrador'`,
            [d.nombre, d.tabla, d.ecuacion, d.descripcion, d.proyecto, d.proyectoNom,
                d.tipoResultado, d.capa, d.grupoGlobal, req.user.id, id]
        );
        res.json({ mensaje: "Borrador actualizado" });
    } catch (error) {
        if (error.code === "23505") {
            return res.status(409).json({ mensaje: "Ya existe una métrica con ese nombre en el proyecto, o esa tabla ya está en uso" });
        }
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// Enviar: el borrador pasa a activa y ya no se puede modificar. Aquí se elige texto plano o tabla
app.post("/calculos/:id/enviar", verificarToken, requiere("metricas.enviar"), async (req, res) => {
    try {
        const id = idValido(req.params.id);
        if (id === null) return res.status(400).json({ mensaje: "Id inválido" });

        const formato = (req.body || {}).formato;
        if (formato !== "texto" && formato !== "tabla") {
            return res.status(400).json({ mensaje: "Elige si se guarda como texto plano o como tabla" });
        }

        const m = await pool.query("SELECT * FROM public.metrica WHERE id = $1", [id]);
        if (m.rowCount === 0) return res.status(404).json({ mensaje: "Métrica no encontrada" });
        if (m.rows[0].estado !== "borrador") {
            return res.status(409).json({ mensaje: "Esta métrica ya fue enviada" });
        }

        let r;
        try {
            r = await calcular(m.rows[0].ecuacion, m.rows[0].proyecto_id);
        } catch (e) {
            if (e instanceof ErrorEcuacion) return res.status(400).json({ mensaje: "Ecuación: " + e.message });
            throw e;
        }
        const vars = r.detalle.filter(u => u.tipo === "variable").map(u => u.nombre.toLowerCase());
        const mets = r.detalle.filter(u => u.tipo === "metrica").map(u => u.nombre.toLowerCase());

        await pool.query(
            `UPDATE public.metrica
             SET estado = 'activa', habilitada = true, formato = $1, variables_usadas = $2, metricas_usadas = $3,
                 enviada_en = NOW(), habilitada_en = NOW(), modificado_por = $4
             WHERE id = $5 AND estado = 'borrador'`,
            [formato, vars, mets, req.user.id, id]
        );
        res.json({ mensaje: "Métrica enviada", resultado: r.valor });
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// Desactivar (pasa al historial) o activar de nuevo: solo admin_super. Nada más se puede cambiar
app.patch("/calculos/:id/desactivar", verificarToken, requiere("metricas.estado"), async (req, res) => {
    try {
        const id = idValido(req.params.id);
        if (id === null) return res.status(400).json({ mensaje: "Id inválido" });

        const m = await pool.query("SELECT nombre, proyecto_id, estado FROM public.metrica WHERE id = $1", [id]);
        if (m.rowCount === 0) return res.status(404).json({ mensaje: "Métrica no encontrada" });
        if (m.rows[0].estado !== "activa") return res.status(409).json({ mensaje: "Solo se pueden desactivar métricas activas" });

        // Si otra métrica activa la usa, no se puede apagar
        const usa = await pool.query(
            `SELECT nombre FROM public.metrica
             WHERE estado = 'activa' AND proyecto_id = $1 AND id <> $2 AND $3 = ANY (metricas_usadas)`,
            [m.rows[0].proyecto_id, id, m.rows[0].nombre.toLowerCase()]
        );
        if (usa.rowCount > 0) {
            return res.status(409).json({ mensaje: "No se puede desactivar: la usa la métrica \"" + usa.rows[0].nombre + "\"" });
        }

        await pool.query(
            `UPDATE public.metrica
             SET estado = 'desactivada', habilitada = false, desactivada_en = NOW(), desactivada_por = $1,
                 habilitada_en = NOW(), modificado_por = $2
             WHERE id = $3`,
            [req.user.nombre, req.user.id, id]
        );
        res.json({ mensaje: "Estado actualizado" });
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

app.patch("/calculos/:id/activar", verificarToken, requiere("metricas.estado"), async (req, res) => {
    try {
        const id = idValido(req.params.id);
        if (id === null) return res.status(400).json({ mensaje: "Id inválido" });

        const m = await pool.query("SELECT ecuacion, proyecto_id, estado FROM public.metrica WHERE id = $1", [id]);
        if (m.rowCount === 0) return res.status(404).json({ mensaje: "Métrica no encontrada" });
        if (m.rows[0].estado !== "desactivada") return res.status(409).json({ mensaje: "Solo se pueden activar métricas desactivadas" });

        // Las métricas que llama deben seguir activas
        try {
            await calcular(m.rows[0].ecuacion, m.rows[0].proyecto_id);
        } catch (e) {
            if (e instanceof ErrorEcuacion) return res.status(409).json({ mensaje: "No se puede activar: " + e.message });
            throw e;
        }

        await pool.query(
            `UPDATE public.metrica
             SET estado = 'activa', habilitada = true, desactivada_en = NULL, desactivada_por = NULL,
                 habilitada_en = NOW(), modificado_por = $1
             WHERE id = $2`,
            [req.user.id, id]
        );
        res.json({ mensaje: "Estado actualizado" });
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// Eliminar: SOLO borradores
app.delete("/calculos/:id", verificarToken, requiere("metricas.borradores"), async (req, res) => {
    try {
        const id = idValido(req.params.id);
        if (id === null) return res.status(400).json({ mensaje: "Id inválido" });

        const result = await pool.query("DELETE FROM public.metrica WHERE id = $1 AND estado = 'borrador'", [id]);
        if (result.rowCount === 0) {
            return res.status(409).json({ mensaje: "Solo se pueden eliminar borradores" });
        }
        res.json({ mensaje: "Borrador eliminado" });
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// ---------- HISTORIAL DE MÉTRICAS (solo las desactivadas) ----------

app.get("/historial", verificarToken, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT m.id, m.nombre, m.nombre_tabla, m.proyecto_nombre, m.tipo_resultado,
                    m.grupo_global_id, g.nombre AS grupo_global_nombre,
                    g.descripcion AS grupo_global_descripcion,
                    m.ecuacion, m.descripcion, m.formato, m.desactivada_en, m.desactivada_por
             FROM public.metrica m
             LEFT JOIN public.grupo_metrica_global g ON g.id = m.grupo_global_id
             WHERE m.estado = 'desactivada'
             ORDER BY m.desactivada_en DESC NULLS LAST, m.id DESC
             LIMIT 500`
        );
        res.json(result.rows);
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// ---------- LOGIN ----------

// Anota el fallo; si ya toca bloquear, avisa cuánto en vez del mensaje genérico
function respuestaCredencialesInvalidas(req, res) {
    const espera = bloqueoLogin.registrarFallo(req.ip);
    if (!espera) return res.status(401).json({ mensaje: "Credenciales inválidas" });
    res.locals.mensajeLogSistema = "IP bloqueada por intentos fallidos de inicio de sesión (" + textoEspera(espera) + ")";
    return responderBloqueo(res, espera, "Credenciales inválidas.");
}

app.post("/login", async (req, res) => {
    try {
        // 0. ¿Esta IP está bloqueada por intentos fallidos?
        const espera = bloqueoLogin.esperaRestanteMs(req.ip);
        if (espera > 0) {
            res.locals.mensajeLogSistema = "Intento de inicio de sesión durante un bloqueo";
            return responderBloqueo(res, espera, "Demasiados intentos fallidos.");
        }
        const body = req.body || {};

        // 1. Leer los datos que envía el cliente (el correo se normaliza)
        const email = normalizarEmail(body.email);
        const password = body.password;

        // 2. Validar que lleguen los dos
        if (!email || typeof password !== "string" || password === "") {
            return res.status(400).json({ mensaje: "Email y contraseña son obligatorios" });
        }

        // 3. Buscar el usuario por email (activo o no; el estado se revisa después)
        const result = await pool.query(
            "SELECT * FROM public.usuarios WHERE email = $1",
            [email]
        );

        // 4. Si no existe, mensaje genérico
        if (result.rows.length === 0) {
            res.locals.mensajeLogSistema = "Intento de inicio de sesión con correo no registrado";
            return respuestaCredencialesInvalidas(req, res);
        }

        const usuario = result.rows[0];

        // 5. Comparar la clave escrita con el hash guardado
        const ok = await bcrypt.compare(password, usuario.password_hash);

        // 6. Si no coincide, el MISMO mensaje que arriba
        if (!ok) {
            res.locals.mensajeLogSistema = "Intento de inicio de sesión con contraseña incorrecta";
            return respuestaCredencialesInvalidas(req, res);
        }

        // Clave correcta: los fallos anteriores de esta IP se olvidan
        bloqueoLogin.registrarAcierto(req.ip);

        // 7. Clave correcta pero cuenta desactivada o sin activar
        if (usuario.desactivado) {
            res.locals.mensajeLogSistema = "Intento de inicio de sesión con cuenta desactivada";
            return res.status(403).json({
                codigo: "DESACTIVADA",
                mensaje: "Warning: usuario con cuenta desactivada, debe comunicarse con el admin."
            });
        }
        if (!usuario.activo) {
            res.locals.mensajeLogSistema = "Intento de inicio de sesión con cuenta pendiente de activación";
            return res.status(403).json({ mensaje: "Tu cuenta está pendiente de activación por un administrador" });
        }

        // 8. Crear el token (sin contraseña ni hash adentro)
        const token = jwt.sign(
            { id: usuario.id, nombre: usuario.nombre, rol: usuario.rol },
            process.env.JWT_SECRET,
            { expiresIn: DURACION_SESION }
        );

        auditar(usuario, "iniciar sesión", "sesion", usuario.email, req.ip);
        registrarLogSistema({ nivel: "info", origen: "sesion", accion: "login", mensaje: "Inicio de sesión exitoso", detalle: usuario.email, usuario, ip: req.ip });

        // 9. El token va en una cookie HttpOnly. Solo un cliente de API (Power BI, scripts) lo recibe también en el cuerpo
        const { exp, iat } = jwt.decode(token);
        res.set("Set-Cookie", sesion.cookieDeSesion(token, sesion.esSegura(req), exp - iat));
        res.json({
            ...(body.cliente === "api" ? { token } : {}),
            usuario: { id: usuario.id, nombre: usuario.nombre, rol: usuario.rol, permisos: await permisos.delRol(usuario.rol) }
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// Cierra la sesión: borra la cookie (el navegador no puede hacerlo, es HttpOnly)
app.post("/logout", (req, res) => {
    res.set("Set-Cookie", sesion.cookieVencida(sesion.esSegura(req)));
    res.json({ mensaje: "Sesión cerrada" });
});

// ---------- REGISTRO PÚBLICO (la cuenta nace sin activar) ----------

app.post("/registro", limitarRegistro, async (req, res) => {
    try {
        const body = req.body || {};

        // Ojo: NO se lee "rol" del body. Quien se registra siempre es "usuario"
        const nombre = textoLimpio(body.nombre);
        const email = normalizarEmail(body.email);
        const password = body.password;

        // 1. Campos obligatorios
        if (!nombre || !email || typeof password !== "string" || password === "") {
            return res.status(400).json({ mensaje: "Nombre, email y contraseña son obligatorios" });
        }

        // 2. Nombre y correo
        const errorDatos = errorDatosUsuario(nombre, email);
        if (errorDatos) {
            return res.status(400).json({ mensaje: errorDatos });
        }

        // 3. Contraseña
        const errorPass = errorClave(password);
        if (errorPass) {
            return res.status(400).json({ mensaje: errorPass });
        }

        // 4. Hash de la contraseña
        const hash = await bcrypt.hash(password, 10);

        // 5. Insertar con activo = false y rol fijo "usuario"
        await pool.query(
            `INSERT INTO public.usuarios (nombre, email, password_hash, rol, activo)
             VALUES ($1, $2, $3, 'usuario', false)`,
            [nombre, email, hash]
        );

        registrarLogSistema({
            nivel: "info",
            origen: "registro",
            accion: "POST /registro",
            mensaje: "Nuevo usuario registrado",
            detalle: nombre + " (" + email + ")",
            ip: req.ip
        });
        res.status(201).json({ mensaje: "Registro recibido. Un administrador debe activar tu cuenta." });
    } catch (error) {
        // 23505 = email duplicado (columna UNIQUE)
        if (error.code === "23505") {
            res.locals.mensajeLogSistema = "Intento de registro con correo ya registrado";
            return res.status(409).json({ mensaje: "El email ya está registrado" });
        }
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// ---------- USUARIOS (permiso usuarios.gestionar; eliminar, usuarios.eliminar) ----------
// Quien no es Admin Super no puede crear, editar, desactivar ni eliminar cuentas Admin Super, ni dar ese rol:
// así nadie se sube de rol solo.
const esSuperReq = req => req.user.rol === "admin_super";

async function protegerSuper(req, res, next) {
    if (esSuperReq(req)) return next();
    try {
        const id = idValido(req.params.id);
        const r = id === null ? { rows: [] } : await pool.query("SELECT rol FROM public.usuarios WHERE id = $1", [id]);
        if (r.rows[0] && r.rows[0].rol === "admin_super") {
            return res.status(403).json({ mensaje: "Solo un Admin Super puede cambiar una cuenta Admin Super" });
        }
        next();
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
}

// Listar usuarios (los no activos primero)
app.get("/usuarios", verificarToken, requiere("usuarios.gestionar"), async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT id, nombre, email, rol, activo, desactivado, creado_en
             FROM public.usuarios
             ORDER BY activo ASC, id`
        );
        res.json(result.rows);
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// Crear usuario directamente (ya activo)
app.post("/usuarios", verificarToken, requiere("usuarios.gestionar"), async (req, res) => {
    try {
        const body = req.body || {};

        const nombre = textoLimpio(body.nombre);
        const email = normalizarEmail(body.email);
        const password = body.password;

        // 1. Campos obligatorios
        if (!nombre || !email || typeof password !== "string" || password === "") {
            return res.status(400).json({ mensaje: "Nombre, email y contraseña son obligatorios" });
        }

        // 2. Nombre y correo
        const errorDatos = errorDatosUsuario(nombre, email);
        if (errorDatos) {
            return res.status(400).json({ mensaje: errorDatos });
        }

        // 3. Contraseña
        const errorPass = errorClave(password);
        if (errorPass) {
            return res.status(400).json({ mensaje: errorPass });
        }

        // 4. Rol permitido (si no viene, será "usuario")
        const rolFinal = body.rol || "usuario";
        if (!ROLES.includes(rolFinal)) {
            return res.status(400).json({ mensaje: "Rol inválido" });
        }
        if (rolFinal === "admin_super" && !esSuperReq(req)) {
            return res.status(403).json({ mensaje: "Solo un Admin Super puede dar el rol Admin Super" });
        }

        // 5. Hash de la contraseña
        const hash = await bcrypt.hash(password, 10);

        // 6. Insertar ya activo (lo crea un admin) sin devolver nunca el hash
        const result = await pool.query(
            `INSERT INTO public.usuarios (nombre, email, password_hash, rol, activo)
             VALUES ($1, $2, $3, $4, true)
             RETURNING id, nombre, email, rol, activo`,
            [nombre, email, hash, rolFinal]
        );

        res.status(201).json(result.rows[0]);
    } catch (error) {
        // 23505 = email duplicado (columna UNIQUE)
        if (error.code === "23505") {
            return res.status(409).json({ mensaje: "El email ya existe" });
        }
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// Modificar un usuario: nombre, correo, rol y, si se envía, contraseña nueva
app.put("/usuarios/:id", verificarToken, requiere("usuarios.gestionar"), async (req, res) => {
    try {
        const id = idValido(req.params.id);
        if (id === null) {
            return res.status(400).json({ mensaje: "Id inválido" });
        }

        const body = req.body || {};

        const nombre = textoLimpio(body.nombre);
        const email = normalizarEmail(body.email);
        const rol = body.rol;
        const password = body.password;

        // 1. Campos obligatorios
        if (!nombre || !email || !rol) {
            return res.status(400).json({ mensaje: "Nombre, email y rol son obligatorios" });
        }

        // 2. Nombre y correo
        const errorDatos = errorDatosUsuario(nombre, email);
        if (errorDatos) {
            return res.status(400).json({ mensaje: errorDatos });
        }

        // 3. Rol permitido
        if (!ROLES.includes(rol)) {
            return res.status(400).json({ mensaje: "Rol inválido" });
        }

        // 4. Nadie cambia su propio rol (así siempre queda alguien con control total)
        if (id === req.user.id && rol !== req.user.rol) {
            return res.status(400).json({ mensaje: "No puedes cambiar tu propio rol" });
        }
        // 4b. Las cuentas y el rol Admin Super solo los toca un Admin Super
        if (!esSuperReq(req)) {
            const actual = await pool.query("SELECT rol FROM public.usuarios WHERE id = $1", [id]);
            if (rol === "admin_super" || (actual.rows[0] && actual.rows[0].rol === "admin_super")) {
                return res.status(403).json({ mensaje: "Solo un Admin Super puede cambiar una cuenta Admin Super" });
            }
        }

        // 5. La contraseña es opcional; si viene, se valida
        const cambiaClave = password !== undefined && password !== null && password !== "";
        if (cambiaClave) {
            const errorPass = errorClave(password);
            if (errorPass) {
                return res.status(400).json({ mensaje: errorPass });
            }
        }

        let result;

        if (cambiaClave) {
            const hash = await bcrypt.hash(password, 10);
            result = await pool.query(
                `UPDATE public.usuarios
                 SET nombre = $1, email = $2, rol = $3, password_hash = $4
                 WHERE id = $5
                 RETURNING id, nombre, email, rol, activo, desactivado`,
                [nombre, email, rol, hash, id]
            );
        } else {
            result = await pool.query(
                `UPDATE public.usuarios
                 SET nombre = $1, email = $2, rol = $3
                 WHERE id = $4
                 RETURNING id, nombre, email, rol, activo, desactivado`,
                [nombre, email, rol, id]
            );
        }

        if (result.rowCount === 0) {
            return res.status(404).json({ mensaje: "Usuario no encontrado" });
        }

        res.json(result.rows[0]);
    } catch (error) {
        // 23505 = email duplicado (columna UNIQUE)
        if (error.code === "23505") {
            return res.status(409).json({ mensaje: "Ese correo ya lo usa otra cuenta" });
        }
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// Activar un usuario pendiente o reactivar uno desactivado
app.patch("/usuarios/:id/activar", verificarToken, requiere("usuarios.gestionar"), protegerSuper, async (req, res) => {
    try {
        const id = idValido(req.params.id);
        if (id === null) {
            return res.status(400).json({ mensaje: "Id inválido" });
        }

        const result = await pool.query(
            `UPDATE public.usuarios SET activo = true, desactivado = false
             WHERE id = $1
             RETURNING id, nombre, email, rol, activo, desactivado`,
            [id]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ mensaje: "Usuario no encontrado" });
        }

        res.json(result.rows[0]);
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// Desactivar un usuario activo (no se borra, solo no puede entrar)
app.patch("/usuarios/:id/desactivar", verificarToken, requiere("usuarios.gestionar"), protegerSuper, async (req, res) => {
    try {
        const id = idValido(req.params.id);
        if (id === null) {
            return res.status(400).json({ mensaje: "Id inválido" });
        }

        // No puedes desactivar tu propia cuenta
        if (id === req.user.id) {
            return res.status(400).json({ mensaje: "No puedes desactivar tu propia cuenta" });
        }

        const result = await pool.query(
            `UPDATE public.usuarios SET activo = false, desactivado = true
             WHERE id = $1
             RETURNING id, nombre, email, rol, activo, desactivado`,
            [id]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ mensaje: "Usuario no encontrado" });
        }

        res.json(result.rows[0]);
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// Rechazar (pendiente) o eliminar (activo o desactivado) un usuario: se borra de la base
app.delete("/usuarios/:id", verificarToken, requiere("usuarios.eliminar"), protegerSuper, async (req, res) => {
    try {
        const id = idValido(req.params.id);
        if (id === null) {
            return res.status(400).json({ mensaje: "Id inválido" });
        }

        // No puedes borrar tu propia cuenta
        if (id === req.user.id) {
            return res.status(400).json({ mensaje: "No puedes eliminar tu propia cuenta" });
        }

        const result = await pool.query(
            "DELETE FROM public.usuarios WHERE id = $1",
            [id]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ mensaje: "Usuario no encontrado" });
        }

        res.json({ mensaje: "Usuario eliminado" });
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// ---------- ROLES Y PERMISOS ----------

// Catálogo, roles, cuántas cuentas activas tiene cada uno y qué permisos tiene cada rol
app.get("/roles/permisos", verificarToken, requiere("usuarios.gestionar", "roles.editar"), async (req, res) => {
    try {
        const cuentas = await pool.query(
            "SELECT rol, COUNT(*)::int AS activos FROM public.usuarios WHERE activo GROUP BY rol");
        res.set("Cache-Control", "private, max-age=0, must-revalidate");
        res.json({
            roles: ROLES.map(rol => ({
                rol, ...INFO_ROLES[rol],
                activos: (cuentas.rows.find(f => f.rol === rol) || { activos: 0 }).activos
            })),
            catalogo: CATALOGO,
            asignados: await permisos.asignados(),
            puede_editar: await permisos.tiene(req.user.rol, "roles.editar")
        });
    } catch (error) {
        console.error("No se pudieron entregar los permisos:", error);
        res.status(500).json({ mensaje: "No se pudieron cargar los permisos" });
    }
});

// Guardar los permisos de los roles. Body: { asignados: { admin: [...], usuario: [...] } }
app.put("/roles/permisos", verificarToken, requiere("roles.editar"), async (req, res) => {
    try {
        const pedidos = (req.body || {}).asignados;
        if (!pedidos || typeof pedidos !== "object") {
            return res.status(400).json({ mensaje: "Faltan los permisos de los roles" });
        }
        const antes = await permisos.asignados();
        const asignados = await permisos.guardar(pedidos, req.user.id);
        const cambios = ROLES.filter(rol => rol !== "admin_super").map(rol => {
            const mas = asignados[rol].filter(c => !antes[rol].includes(c));
            const menos = antes[rol].filter(c => !asignados[rol].includes(c));
            return mas.length || menos.length
                ? INFO_ROLES[rol].etiqueta + ": " + [...mas.map(c => "+" + c), ...menos.map(c => "-" + c)].join(" ") : null;
        }).filter(Boolean);
        registrarLogSistema({ nivel: "info", origen: "roles", accion: "PUT /roles/permisos", mensaje: "Permisos de roles actualizados",
            detalle: cambios.join("; ") || "sin cambios", usuario: req.user, ip: req.ip });
        auditar(req.user, "cambiar permisos", "roles", cambios.join("; ") || "sin cambios", req.ip);
        res.json({ asignados });
    } catch (error) {
        console.error("No se pudieron guardar los permisos:", error);
        res.status(500).json({ mensaje: "No se pudieron guardar los permisos" });
    }
});

// ---------- AUDITORÍA (permiso actividad.ver) ----------

// ?q= texto (usuario, acción, detalle) · ?orden=asc|desc · ?desde= ?hasta= (YYYY-MM-DD)
// Filas por página pedidas por el cliente (para que la tabla quepa en su pantalla), entre 3 y 50
function porPaginaSolicitada(valor, defecto) {
    const n = Number.parseInt(valor, 10);
    return Number.isInteger(n) ? Math.min(50, Math.max(3, n)) : defecto;
}

app.get("/auditoria", verificarToken, requiere("actividad.ver"), async (req, res) => {
    try {
        const orden = req.query.orden === "asc" ? "ASC" : "DESC";
        const cond = [], vals = [];
        const paginaSolicitada = Number.parseInt(req.query.pagina, 10);
        const pagina = Number.isInteger(paginaSolicitada) && paginaSolicitada > 0 ? paginaSolicitada : 1;
        const porPagina = porPaginaSolicitada(req.query.por_pagina, 10);

        if (typeof req.query.q === "string" && req.query.q.trim() !== "") {
            vals.push("%" + req.query.q.trim() + "%");
            cond.push(`(usuario_nombre ILIKE $${vals.length} OR accion ILIKE $${vals.length} OR entidad ILIKE $${vals.length} OR detalle ILIKE $${vals.length})`);
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.desde || "")) {
            vals.push(req.query.desde);
            cond.push(`creado_en >= $${vals.length}::date`);
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.hasta || "")) {
            vals.push(req.query.hasta);
            cond.push(`creado_en < ($${vals.length}::date + 1)`);
        }

        const filtro = cond.length ? "WHERE " + cond.join(" AND ") : "";
        const totalResult = await pool.query(
            `SELECT COUNT(*)::integer AS total
             FROM public.auditoria
             ${filtro}`,
            vals
        );
        const total = totalResult.rows[0].total;
        const totalPaginas = Math.max(1, Math.ceil(total / porPagina));
        const paginaActual = Math.min(pagina, totalPaginas);
        const result = await pool.query(
            `SELECT id, usuario_id, usuario_nombre, rol, accion, entidad, detalle, ip, creado_en
             FROM public.auditoria
             ${filtro}
             ORDER BY creado_en ${orden}, id ${orden}
             LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}`,
            [...vals, porPagina, (paginaActual - 1) * porPagina]
        );
        res.json({
            registros: result.rows,
            total,
            pagina: paginaActual,
            por_pagina: porPagina,
            total_paginas: totalPaginas
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

app.get("/logs-sistema", verificarToken, requiere("actividad.ver"), async (req, res) => {
    try {
        const orden = req.query.orden === "asc" ? "ASC" : "DESC";
        const cond = [], vals = [];
        const paginaSolicitada = Number.parseInt(req.query.pagina, 10);
        const pagina = Number.isInteger(paginaSolicitada) && paginaSolicitada > 0 ? paginaSolicitada : 1;
        const porPagina = porPaginaSolicitada(req.query.por_pagina, 15);

        if (typeof req.query.q === "string" && req.query.q.trim() !== "") {
            vals.push("%" + req.query.q.trim() + "%");
            cond.push(`(usuario_nombre ILIKE $${vals.length} OR accion ILIKE $${vals.length} OR origen ILIKE $${vals.length} OR mensaje ILIKE $${vals.length} OR detalle ILIKE $${vals.length})`);
        }
        if (typeof req.query.nivel === "string" && ["info", "warn", "error"].includes(req.query.nivel)) {
            vals.push(req.query.nivel);
            cond.push(`nivel = $${vals.length}`);
        }
        if (typeof req.query.origen === "string" && req.query.origen.trim() !== "") {
            vals.push(req.query.origen.trim());
            cond.push(`origen = $${vals.length}`);
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.desde || "")) {
            vals.push(req.query.desde);
            cond.push(`creado_en >= $${vals.length}::date`);
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.hasta || "")) {
            vals.push(req.query.hasta);
            cond.push(`creado_en < ($${vals.length}::date + 1)`);
        }

        const filtro = cond.length ? "WHERE " + cond.join(" AND ") : "";
        const totalResult = await pool.query(
            `SELECT COUNT(*)::integer AS total
             FROM public.logs_sistema
             ${filtro}`,
            vals
        );
        const total = totalResult.rows[0].total;
        const totalPaginas = Math.max(1, Math.ceil(total / porPagina));
        const paginaActual = Math.min(pagina, totalPaginas);
        const result = await pool.query(
            `SELECT id, nivel, origen, accion, mensaje, detalle, usuario_id, usuario_nombre, rol, ip, creado_en
             FROM public.logs_sistema
             ${filtro}
             ORDER BY creado_en ${orden}, id ${orden}
             LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}`,
            [...vals, porPagina, (paginaActual - 1) * porPagina]
        );
        res.json({
            registros: result.rows,
            total,
            pagina: paginaActual,
            por_pagina: porPagina,
            total_paginas: totalPaginas
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// ---------- MI PERFIL (cualquier usuario con sesión) ----------

// Cambiar nombre, correo y, si se envía, contraseña (exige la actual)
app.put("/perfil", verificarToken, async (req, res) => {
    try {
        const body = req.body || {};
        const nombre = textoLimpio(body.nombre);
        const email = normalizarEmail(body.email);

        if (!nombre || !email) {
            return res.status(400).json({ mensaje: "Nombre y correo son obligatorios" });
        }
        const errorDatos = errorDatosUsuario(nombre, email);
        if (errorDatos) {
            return res.status(400).json({ mensaje: errorDatos });
        }

        const nueva = body.passwordNueva;
        const cambiaClave = typeof nueva === "string" && nueva !== "";

        if (cambiaClave) {
            const errorPass = errorClave(nueva);
            if (errorPass) {
                return res.status(400).json({ mensaje: errorPass });
            }
            const actual = await pool.query("SELECT password_hash FROM public.usuarios WHERE id = $1", [req.user.id]);
            const ok = typeof body.passwordActual === "string" &&
                await bcrypt.compare(body.passwordActual, actual.rows[0].password_hash);
            if (!ok) {
                return res.status(400).json({ mensaje: "La contraseña actual no es correcta" });
            }
        }

        const result = cambiaClave
            ? await pool.query(
                `UPDATE public.usuarios SET nombre = $1, email = $2, password_hash = $3 WHERE id = $4
                 RETURNING id, nombre, email, rol`,
                [nombre, email, await bcrypt.hash(nueva, 10), req.user.id])
            : await pool.query(
                `UPDATE public.usuarios SET nombre = $1, email = $2 WHERE id = $3
                 RETURNING id, nombre, email, rol`,
                [nombre, email, req.user.id]);

        res.json(result.rows[0]);
    } catch (error) {
        if (error.code === "23505") {
            return res.status(409).json({ mensaje: "Ese correo ya lo usa otra cuenta" });
        }
        console.error(error);
        res.status(500).json({ mensaje: "Error del servidor" });
    }
});

// ---------- ARRANQUE (siempre al final) ----------

const PUERTO = Number(process.env.PORT) || 3000;
const LINEA = "=".repeat(60);

// Una línea en la consola cada vez que termina una lectura de PRISMA
function avisarSincronizacion({ estado, errores, resumen }) {
    const hora = new Date().toLocaleTimeString("es-CO");
    if (estado === "exito") {
        const r = resumen || {};
        console.log("✅ " + hora + " Lectura de PRISMA completada: " +
            (r.inventario ? r.inventario.visibles : "?") + " iniciativas visibles, " +
            (r.ejecuciones ? r.ejecuciones.filas : 0) + " ejecuciones nuevas.");
    } else {
        const e = errores[0] || {};
        console.log("⚠️ " + hora + " Lectura de PRISMA con error (" + (e.codigo || estado) + "): " + (e.mensaje || "") +
            (e.codigo === "ERROR_RED" ? " Se reintenta en la próxima revisión (máximo 10 minutos)." : " Se reintenta en 1 hora."));
    }
}

app.listen(PUERTO, async () => {
    // Comprueba la conexión a la base antes de mostrar el resumen
    let estadoBd;
    try {
        await pool.query("SELECT 1");
        await prepararAuditoria();
    await prepararLogsSistema();
        await prepararEsquema();
        await prepararTablasPrisma(pool);
        estadoBd = "conectada";
    } catch (error) {
        estadoBd = "SIN CONEXIÓN (" + (error.message || error.code || "error") + ")";
    }

    // Lectura de la API de PRISMA cada 24 h, o antes si aparece una iniciativa nueva: apagada salvo PRISMA_SYNC_HABILITADA=true
    const sincronizacionActiva = crearSincronizacionPrisma({
        pool,
        idsExistentes: () => idsDeLaCopia(prismaPool),
        registrarLog: registrarLogSistema,
        alTerminar: resultado => {
            cacheResumenDashboard = null;
            cacheHorasAhorradasAcumuladas = null;
            avisarSincronizacion(resultado);
        },
        alLeerDiaEnCurso: () => { cacheResumenDashboard = null; }
    }).iniciar();

    // Tipo de cambio del mes: se revisa al reiniciar y luego cada hora; solo se lee de la API si al mes le faltan tasas
    tiposCambioAutomaticos = estadoBd === "conectada" && tiposCambio.iniciar();

    // Detalle anual: al terminar un mes, su resultado pasa solo desde el Detalle global. Se revisa al arrancar y cada hora
    if (estadoBd === "conectada") {
        const pasarMeses = () => cerrarMesesAnuales().catch(error => console.error("No se pudo actualizar el detalle anual:", error));
        pasarMeses();
        setInterval(pasarMeses, 60 * 60 * 1000).unref();
    }

    let lineaApi, lineaCopia, lineaFuente;
    try {
        const p = await proyectosPrisma.estado();
        lineaApi = (p.api.ambiente || "sin URL configurada") + " - " + (p.api.visibles === null
            ? "sin lecturas exitosas todavía"
            : "conectada, " + p.api.visibles + " iniciativas (última lectura: " + new Date(p.api.ultima_lectura).toLocaleString("es-CO") + ")");
        // Es el intento ANTERIOR a este arranque: si la sincronización está habilitada, se vuelve a leer ahora mismo
        if (p.api.ultimo_estado && p.api.ultimo_estado !== "exito") {
            lineaApi += " - intento anterior: " + (p.api.ultimo_error || p.api.ultimo_estado) +
                (sincronizacionActiva ? " (leyendo de nuevo, el resultado aparece abajo)" : "");
        }
        // La copia local es solo un respaldo de referencia: MIDAS calcula con lo leído de la API
        lineaCopia = (p.copia.implementadas === null ? "SIN CONEXIÓN" : p.copia.implementadas + " implementadas") +
            (p.fuente === "api" ? ", solo de respaldo" : "");
        lineaFuente = p.fuente === "api" ? "la API de PRISMA" : "la copia local (la API aún no tiene lecturas)";
    } catch (error) {
        lineaApi = lineaCopia = lineaFuente = "SIN CONEXIÓN (" + (error.message || error.code || "error") + ")";
    }

    // Emojis como códigos Unicode: así no se dañan si el archivo se guarda con otra codificación
    const fila = (emoji, etiqueta, valor) => console.log(emoji + " " + etiqueta.padEnd(15) + ": " + valor);
    console.log(LINEA);
    console.log("\u{1F680} MIDAS · PANEL DE ADMINISTRACIÓN - EXPRESS + POSTGRESQL");
    console.log(LINEA);
    fila("\u{1F512}", "Login", "http://localhost:" + PUERTO + "/auth/login.html (o con Live Server: http://127.0.0.1:5500/frontend/auth/login.html)");
    fila("\u{1F4BE}", "Base de datos", process.env.DB_NAME + " @ " + process.env.DB_HOST + ":" + process.env.DB_PORT + " - " + estadoBd);
    fila("\u{1F504}", "Sincronización", "cada 24 h y al detectar una iniciativa nueva (revisa cada 10 min), " + (sincronizacionActiva ? "habilitada" : "apagada"));
    fila("\u{1F50C}", "API de PRISMA", lineaApi);
    fila("\u{1F4B1}", "Tipos de cambio", tiposCambioAutomaticos
        ? "automáticos: se guardan al comenzar cada mes y quedan fijos todo el mes (" + (process.env.TIPOS_CAMBIO_API_URL ? "API configurada" : "ExchangeRate-API") + ")"
        : "solo a mano (TIPOS_CAMBIO_AUTOMATICO=false)");
    fila("\u{1F4C4}", "Informes", "http://localhost:" + PUERTO + "/api/informes (JSON o ?formato=csv)");
    fila("\u{1F4C1}", "Respaldo PRISMA", (PRISMA_REAL ? process.env.PRISMA_DB_NAME : process.env.DB_NAME) + " (esquema " + ESQUEMA_PRISMA + "): " +
        (ESQUEMA_PRISMA === "prisma_demo" ? "DATOS FICTICIOS [DEMO], " : "") + lineaCopia);
    fila("\u{1F4CA}", "Datos desde", lineaFuente);
    fila("\u{1F464}", "Primer admin", "node crearAdmin.js (ver README)");
    fila("\u{1F6D1}", "Detener", "Ctrl + C");
    console.log(LINEA);
});