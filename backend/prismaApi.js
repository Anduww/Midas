// Cliente de SOLO LECTURA de la API de PRISMA (/api/v1). Solo hace GET.
// El token nunca se escribe en mensajes de error ni en logs.

const LIMITE_PAGINA = 200;
const MAX_PAGINAS = 10000;

class ErrorPrisma extends Error {
    constructor(codigo, mensaje, { estado = null, reintentable = false } = {}) {
        super(mensaje);
        this.name = "ErrorPrisma";
        this.codigo = codigo;
        this.estado = estado;
        this.reintentable = reintentable;
    }
}

// Lee y valida la configuración. No hay valores por defecto: si falta algo, se informa.
function leerConfiguracion(env = process.env) {
    const urlTexto = (env.PRISMA_API_BASE_URL || "").trim();
    const token = (env.PRISMA_API_TOKEN || "").trim();
    const faltantes = [];
    if (!urlTexto) faltantes.push("PRISMA_API_BASE_URL");
    if (!token) faltantes.push("PRISMA_API_TOKEN");
    if (faltantes.length) {
        throw new ErrorPrisma("CONFIGURACION_INCOMPLETA", "Faltan variables en el .env: " + faltantes.join(", "));
    }
    if (!/^[\x21-\x7e]+$/.test(token)) {
        throw new ErrorPrisma("CONFIGURACION_INVALIDA", "PRISMA_API_TOKEN contiene espacios o caracteres no válidos.");
    }

    let url;
    try {
        url = new URL(urlTexto);
    } catch (error) {
        throw new ErrorPrisma("CONFIGURACION_INVALIDA", "PRISMA_API_BASE_URL no es una URL válida.");
    }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        throw new ErrorPrisma("CONFIGURACION_INVALIDA",
            "PRISMA_API_BASE_URL debe ser http(s), sin credenciales, parámetros ni fragmento.");
    }
    // Se acepta la URL con o sin /api/v1 al final
    const raiz = (url.origin + url.pathname).replace(/\/+$/, "").replace(/\/api\/v1$/, "");
    return { raiz, base: raiz + "/api/v1", token };
}

// Origen (sin token ni rutas) del ambiente configurado, o null si no hay una URL válida
function ambienteConfigurado(env = process.env) {
    try {
        return new URL((env.PRISMA_API_BASE_URL || "").trim()).origin;
    } catch (error) {
        return null;
    }
}

function crearClientePrisma({
    env = process.env,
    fetch = globalThis.fetch,
    esperar = ms => new Promise(resolve => setTimeout(resolve, ms)),
    timeoutMs = 15000,
    reintentos = 3,
    esperaBaseMs = 1000
} = {}) {
    const { raiz, base, token } = leerConfiguracion(env);
    const sinToken = texto => String(texto).split(token).join("[oculto]").slice(0, 300);

    async function intentar(url, autenticada) {
        let respuesta, texto;
        try {
            respuesta = await fetch(url, {
                method: "GET",
                headers: autenticada
                    ? { Accept: "application/json", Authorization: "Bearer " + token }
                    : { Accept: "application/json" },
                redirect: "manual", // una redirección nunca debe llevarse el token a otro sitio
                signal: AbortSignal.timeout(timeoutMs) // cubre también la lectura del cuerpo
            });
            texto = await respuesta.text();
        } catch (error) {
            const vencio = error && (error.name === "TimeoutError" || error.name === "AbortError");
            throw new ErrorPrisma(vencio ? "TIEMPO_AGOTADO" : "ERROR_RED",
                vencio ? "PRISMA no respondió a tiempo." : "No se pudo conectar con PRISMA.", { reintentable: true });
        }

        let cuerpo = null;
        try {
            cuerpo = JSON.parse(texto);
        } catch (error) {
            // Se resuelve abajo: un error puede no traer JSON (p. ej. un proxy); un 200 sin JSON no es válido
        }
        if (respuesta.status !== 200) {
            const estado = respuesta.status;
            const codigo = cuerpo && typeof cuerpo.error === "string" ? sinToken(cuerpo.error) : "HTTP_" + estado;
            const mensaje = cuerpo && typeof cuerpo.mensaje === "string"
                ? sinToken(cuerpo.mensaje) : "PRISMA respondió HTTP " + estado + ".";
            throw new ErrorPrisma(codigo, mensaje, { estado, reintentable: estado === 429 || estado >= 500 });
        }
        if (cuerpo === null || typeof cuerpo !== "object" || Array.isArray(cuerpo)) {
            throw new ErrorPrisma("RESPUESTA_INVALIDA", "PRISMA respondió algo que no es un objeto JSON.", { estado: 200 });
        }
        return cuerpo;
    }

    async function pedir(url, autenticada = true) {
        for (let intento = 0; ; intento++) {
            try {
                return await intentar(url, autenticada);
            } catch (error) {
                if (!(error instanceof ErrorPrisma) || !error.reintentable || intento >= reintentos) throw error;
                await esperar(esperaBaseMs * 2 ** intento);
            }
        }
    }

    // Devuelve TODAS las filas o lanza: nunca una lista parcial
    async function listar(ruta, filtros = {}) {
        const items = [];
        const vistos = new Set();
        let cursor = null;
        for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
            const parametros = new URLSearchParams({ ...filtros, limite: String(LIMITE_PAGINA) });
            if (cursor !== null) parametros.set("cursor", cursor);
            const cuerpo = await pedir(base + ruta + "?" + parametros);
            const siguiente = cuerpo.siguiente_cursor;
            if (!Array.isArray(cuerpo.items) || (siguiente !== null && (typeof siguiente !== "string" || !siguiente))) {
                throw new ErrorPrisma("RESPUESTA_INVALIDA", "La página de PRISMA no tiene la forma del contrato.", { estado: 200 });
            }
            for (const item of cuerpo.items) items.push(item);
            if (siguiente === null) return items;
            if (vistos.has(siguiente)) {
                throw new ErrorPrisma("CURSOR_REPETIDO", "PRISMA repitió un cursor; la lectura no se completó.");
            }
            vistos.add(siguiente);
            cursor = siguiente;
        }
        throw new ErrorPrisma("DEMASIADAS_PAGINAS", "La lectura superó el máximo de páginas.");
    }

    return {
        // /health está en la raíz de PRISMA, fuera de /api/v1, y no lleva token
        salud: () => pedir(raiz + "/health", false),
        iniciativas: () => listar("/iniciativas"),
        entradas: desde => listar("/iniciativas/entradas", { desde }),
        salidas: desde => listar("/iniciativas/salidas", { desde }),
        detalle: codigo => pedir(base + "/iniciativas/" + encodeURIComponent(codigo)),
        mediciones: filtros => listar("/mediciones", filtros),
        ejecuciones: filtros => listar("/ejecuciones", filtros)
    };
}

module.exports = { crearClientePrisma, ambienteConfigurado, leerConfiguracion, ErrorPrisma };
