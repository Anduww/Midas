// Cookie de sesión de MIDAS: el JWT viaja en una cookie HttpOnly, así que el JavaScript de la página no puede leerlo
// (un XSS no se lleva la sesión). SameSite=Strict evita que otro sitio la envíe en una petición cruzada.
const NOMBRE_COOKIE = "midas_sesion";

// "a=1; b=2" -> { a: "1", b: "2" }
function leerCookies(encabezado) {
    const cookies = {};
    for (const parte of String(encabezado || "").split(";")) {
        const i = parte.indexOf("=");
        if (i < 1) continue;
        const nombre = parte.slice(0, i).trim();
        if (!nombre || nombre in cookies) continue;
        try { cookies[nombre] = decodeURIComponent(parte.slice(i + 1).trim()); } catch { /* valor mal codificado: se ignora */ }
    }
    return cookies;
}

// Secure se pide con COOKIE_SECURE=true; sin definirla, solo cuando la conexión llegó por HTTPS
// (detrás de un proxy, TRUST_PROXY hace que Express crea en X-Forwarded-Proto)
function esSegura(req, entorno = process.env) {
    if (entorno.COOKIE_SECURE === "true") return true;
    if (entorno.COOKIE_SECURE === "false") return false;
    return Boolean(req.secure);
}

function atributos(segura) {
    return ["Path=/", "HttpOnly", "SameSite=Strict", ...(segura ? ["Secure"] : [])];
}

// segundos: vida de la cookie, la misma del token (al vencer, el navegador la descarta)
function cookieDeSesion(token, segura, segundos) {
    const vida = Number.isFinite(segundos) && segundos > 0 ? "; Max-Age=" + Math.floor(segundos) : "";
    return NOMBRE_COOKIE + "=" + encodeURIComponent(token) + vida + "; " + atributos(segura).join("; ");
}

function cookieVencida(segura) {
    return NOMBRE_COOKIE + "=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; " + atributos(segura).join("; ");
}

// Una petición con cookie solo vale si viene de la propia página (o de un origen permitido): defensa extra contra CSRF
function origenPermitido(origen, host, permitidos = []) {
    if (!origen) return true; // no es una petición de navegador entre sitios (curl, servidores)
    if (permitidos.includes(origen)) return true;
    try { return new URL(origen).host === host; } catch { return false; }
}

// CORS_ORIGENES="http://a,http://b"; por defecto, el Live Server local del desarrollo
function origenesConCredenciales(entorno = process.env) {
    const lista = entorno.CORS_ORIGENES || "http://localhost:5500,http://127.0.0.1:5500"; // vacío en el .env = el valor por defecto
    return lista.split(",").map(o => o.trim()).filter(Boolean);
}

module.exports = { NOMBRE_COOKIE, leerCookies, esSegura, cookieDeSesion, cookieVencida, origenPermitido, origenesConCredenciales };
