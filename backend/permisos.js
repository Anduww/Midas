// Permisos por rol: qué puede hacer cada rol en MIDAS.
// El catálogo es fijo (cada permiso protege rutas concretas del servidor). Lo que se configura es qué roles lo tienen:
// se guarda en public.rol_permiso y se edita desde Usuarios > Roles y permisos.
// - Admin Super tiene siempre todos los permisos (no se puede quitar: así siempre hay alguien con control total).
// - Los permisos marcados "soloSuper" no se pueden dar a otros roles (evitan que alguien se suba de rol solo).
// - Los permisos "fijo" los tienen todos los roles (consulta básica) y se muestran solo como referencia.

const ROLES = ["admin_super", "admin", "usuario"];

const INFO_ROLES = {
    admin_super: { etiqueta: "Admin Super", descripcion: "Control total. Siempre tiene todos los permisos.", protegido: true },
    admin: { etiqueta: "Admin", descripcion: "Agrega y prepara información: variables, métricas y grupos." },
    usuario: { etiqueta: "Usuario", descripcion: "Consulta el Resumen y sus resultados." }
};

// porDefecto: roles (además de admin_super) que lo tienen hasta que alguien cambie la configuración.
// Coincide con lo que cada rol podía hacer antes de que los permisos fueran configurables.
const CATALOGO = [
    { modulo: "Consulta", icono: "bi-eye", permisos: [
        { clave: "resumen.ver", texto: "Ver el Resumen, los detalles y los tipos de cambio", fijo: true },
        { clave: "panel.ver", texto: "Entrar al panel de administración (consultar variables, métricas, grupos e historial)", porDefecto: ["admin"] }
    ] },
    { modulo: "Variables", icono: "bi-sliders2", permisos: [
        { clave: "variables.crear", texto: "Agregar variables personalizadas", porDefecto: ["admin"] },
        { clave: "variables.editar", texto: "Editar variables (solo si ninguna métrica enviada las usa)" },
        { clave: "variables.estado", texto: "Desactivar y reactivar variables" },
        { clave: "variables.eliminar", texto: "Eliminar variables desactivadas" }
    ] },
    { modulo: "Métricas", icono: "bi-calculator", permisos: [
        { clave: "metricas.borradores", texto: "Crear, editar, previsualizar y eliminar borradores de métricas", porDefecto: ["admin"] },
        { clave: "metricas.enviar", texto: "Enviar métricas para que se calculen", porDefecto: ["admin"] },
        { clave: "metricas.estado", texto: "Desactivar y reactivar métricas activas" }
    ] },
    { modulo: "Grupos globales", icono: "bi-collection", permisos: [
        { clave: "grupos.crear", texto: "Crear grupos globales", porDefecto: ["admin"] },
        { clave: "grupos.editar", texto: "Editar grupos globales" },
        { clave: "grupos.eliminar", texto: "Eliminar grupos globales" }
    ] },
    { modulo: "Tipos de cambio", icono: "bi-currency-exchange", permisos: [
        { clave: "tipos_cambio.editar", texto: "Corregir tipos de cambio a mano (solo con el ingreso manual habilitado)", porDefecto: ["admin"] }
    ] },
    { modulo: "Usuarios", icono: "bi-people", permisos: [
        { clave: "usuarios.gestionar", texto: "Ver, crear, editar, aprobar y desactivar cuentas (sin tocar cuentas Admin Super)" },
        { clave: "usuarios.eliminar", texto: "Eliminar cuentas y rechazar solicitudes de registro" }
    ] },
    { modulo: "Roles", icono: "bi-shield-lock", permisos: [
        { clave: "roles.editar", texto: "Cambiar los permisos de cada rol", soloSuper: true }
    ] },
    { modulo: "Actividad", icono: "bi-journal-text", permisos: [
        { clave: "actividad.ver", texto: "Ver el registro de actividad y los logs del sistema" }
    ] }
];

const PERMISOS = CATALOGO.flatMap(m => m.permisos);
const CLAVES = PERMISOS.map(p => p.clave);
const porClave = Object.fromEntries(PERMISOS.map(p => [p.clave, p]));

function permisosPorDefecto(rol) {
    if (rol === "admin_super") return [...CLAVES];
    return PERMISOS.filter(p => p.fijo || (p.porDefecto || []).includes(rol)).map(p => p.clave);
}

// Deja solo lo que ese rol puede tener: todo para admin_super, sin "soloSuper" y siempre con los fijos para el resto
function normalizar(rol, claves) {
    if (rol === "admin_super") return [...CLAVES];
    const pedidas = new Set(claves);
    return PERMISOS.filter(p => p.fijo || (!p.soloSuper && pedidas.has(p.clave))).map(p => p.clave);
}

async function prepararTablaPermisos(pool) {
    await pool.query(`CREATE TABLE IF NOT EXISTS public.rol_permiso (
        rol           VARCHAR(20) NOT NULL,
        permiso       VARCHAR(40) NOT NULL,
        PRIMARY KEY (rol, permiso)
    )`);
    // Un rol queda "configurado" desde que alguien guarda sus permisos, aunque sea sin ninguno
    await pool.query(`CREATE TABLE IF NOT EXISTS public.rol_configurado (
        rol             VARCHAR(20) PRIMARY KEY,
        actualizado_en  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        actualizado_por INTEGER
    )`);
}

function crearPermisos({ pool }) {
    let cache = null; // { rol: Set(claves) }

    async function cargar() {
        const [filas, configurados] = await Promise.all([
            pool.query("SELECT rol, permiso FROM public.rol_permiso"),
            pool.query("SELECT rol FROM public.rol_configurado")
        ]);
        const hechos = new Set(configurados.rows.map(f => f.rol));
        const nuevo = {};
        for (const rol of ROLES) {
            const guardadas = filas.rows.filter(f => f.rol === rol).map(f => f.permiso);
            nuevo[rol] = new Set(hechos.has(rol) ? normalizar(rol, guardadas) : permisosPorDefecto(rol));
        }
        cache = nuevo;
        return cache;
    }

    async function asignados() {
        const actual = cache || await cargar();
        return Object.fromEntries(ROLES.map(rol => [rol, [...actual[rol]]]));
    }

    async function tiene(rol, clave) {
        const actual = cache || await cargar();
        return Boolean(actual[rol] && actual[rol].has(clave));
    }

    async function delRol(rol) {
        const actual = cache || await cargar();
        return actual[rol] ? [...actual[rol]] : [];
    }

    // cambios: { admin: [claves], usuario: [claves] }. admin_super se ignora (siempre tiene todo)
    async function guardar(cambios, usuarioId) {
        const cliente = await pool.connect();
        try {
            await cliente.query("BEGIN");
            for (const rol of ROLES) {
                if (rol === "admin_super" || !Array.isArray(cambios[rol])) continue;
                const claves = normalizar(rol, cambios[rol].filter(c => CLAVES.includes(c)));
                await cliente.query("DELETE FROM public.rol_permiso WHERE rol = $1", [rol]);
                for (const clave of claves) {
                    await cliente.query("INSERT INTO public.rol_permiso (rol, permiso) VALUES ($1, $2)", [rol, clave]);
                }
                await cliente.query(
                    `INSERT INTO public.rol_configurado (rol, actualizado_por) VALUES ($1, $2)
                     ON CONFLICT (rol) DO UPDATE SET actualizado_en = NOW(), actualizado_por = EXCLUDED.actualizado_por`,
                    [rol, usuarioId || null]);
            }
            await cliente.query("COMMIT");
        } catch (error) {
            await cliente.query("ROLLBACK").catch(() => {});
            throw error;
        } finally {
            cliente.release();
        }
        cache = null;
        return asignados();
    }

    return { cargar, asignados, tiene, delRol, guardar };
}

module.exports = { ROLES, INFO_ROLES, CATALOGO, CLAVES, porClave, permisosPorDefecto, normalizar, prepararTablaPermisos, crearPermisos };
