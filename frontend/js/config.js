// Dirección del backend de MIDAS, para todas las páginas.
// Si la página la entrega el propio backend (como en el servidor), es el mismo origen.
// Con Live Server (puerto 5500) o abriendo el archivo directamente, es el puerto 3000 del mismo equipo.
window.MIDAS_API = window.MIDAS_API || (location.protocol === "file:" ? "http://localhost:3000"
    : location.port === "5500" ? location.protocol + "//" + location.hostname + ":3000"
    : location.origin);

// El token de sesión vive en una cookie HttpOnly que el JavaScript no puede borrar: se pide al servidor que la elimine.
// keepalive deja que la petición termine aunque la página cambie a la pantalla de inicio de sesión.
window.midasCerrarSesion = function () {
    fetch(window.MIDAS_API + "/logout", { method: "POST", keepalive: true }).catch(() => {});
};

// Servidor caído: si MIDAS se apaga con la página abierta:
//  - Entregada por el propio backend (puerto 3000): se recarga y el navegador muestra su propio error
//    ("No se puede acceder a este sitio", ERR_CONNECTION_REFUSED), igual que si la URL no existiera.
//  - Entregada por otro servidor (Live Server o archivo): la página abre, pero queda BLOQUEADA con un aviso
//    (no se puede tocar nada) hasta que el servidor vuelva; entonces se recarga sola.
(function vigilarServidor() {
    const INTERVALO_MS = 2000;
    let recargando = false;
    let bloqueada = false;
    const mismoOrigen = (function () {
        try { return new URL(window.MIDAS_API, location.href).origin === location.origin; } catch (e) { return false; }
    })();

    function bloquearPagina() {
        if (bloqueada) return;
        bloqueada = true;
        const aviso = document.createElement("div");
        aviso.id = "midas-sin-servidor";
        aviso.setAttribute("role", "alertdialog");
        aviso.setAttribute("aria-live", "assertive");
        aviso.style.cssText = "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;" +
            "justify-content:center;padding:24px;background:rgba(10,18,30,.92);color:#fff;text-align:center;" +
            "font-family:system-ui,Segoe UI,Arial,sans-serif;cursor:not-allowed;";
        aviso.innerHTML = '<div style="max-width:440px">' +
            '<div style="font-size:42px;line-height:1">&#9888;</div>' +
            '<h2 style="margin:12px 0 8px;font-size:22px">Sin conexi\u00f3n con el servidor de MIDAS</h2>' +
            '<p style="margin:0;font-size:15px;opacity:.85">No se puede usar MIDAS mientras el servidor est\u00e9 apagado. ' +
            'Esta p\u00e1gina se reanudar\u00e1 sola cuando vuelva.</p></div>';
        document.documentElement.appendChild(aviso);
        // Sin foco ni teclado sobre el contenido de la página
        if (document.body) document.body.inert = true;
        else document.addEventListener("DOMContentLoaded", () => { if (bloqueada) document.body.inert = true; });
    }

    function servidorCaido() {
        if (recargando) return;
        if (mismoOrigen) {
            recargando = true;
            location.reload();
        } else {
            bloquearPagina();
        }
    }

    async function comprobar() {
        if (recargando) return;
        try {
            const resp = await fetchOriginal(window.MIDAS_API + "/health", { cache: "no-store" });
            if (!resp.ok) throw new Error("estado " + resp.status);
            // El servidor volvió: la página bloqueada se recarga para traer datos y sesión al día
            if (bloqueada) {
                recargando = true;
                location.reload();
            }
        } catch (e) {
            servidorCaido();
        }
    }

    // Cualquier petición de la página que falle por red avisa de inmediato, sin esperar al siguiente chequeo
    const fetchOriginal = window.fetch.bind(window);
    // Con la página en otro origen (Live Server) la cookie de sesión solo viaja si la petición lo pide
    window.fetch = (recurso, opciones) => fetchOriginal(recurso, mismoOrigen ? opciones : { credentials: "include", ...opciones }).catch(error => {
        if (error instanceof TypeError) comprobar();
        throw error;
    });

    setInterval(comprobar, INTERVALO_MS);
    comprobar(); // también al abrir la página: con el servidor apagado, nace ya bloqueada

    // Conexión abierta con el servidor: si se corta (se apaga), se recarga al instante
    let cerrandoPagina = false;
    window.addEventListener("beforeunload", () => { cerrandoPagina = true; });
    if (window.EventSource) {
        const vivo = new EventSource(window.MIDAS_API + "/health/vivo");
        vivo.onerror = () => {
            if (cerrandoPagina || recargando) return;
            servidorCaido();
        };
    }
})();
