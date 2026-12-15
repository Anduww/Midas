const API_GUARD = window.MIDAS_API || "http://localhost:3000";
let validacionAccesoActual = 0;
let redireccionAccesoEnCurso = false;
// Al recargar o salir, el navegador cancela las consultas en curso: eso no es un error de sesión
let paginaSaliendo = false;
window.addEventListener("pagehide", () => { paginaSaliendo = true; });
window.addEventListener("beforeunload", () => { paginaSaliendo = true; });

document.documentElement.style.visibility = "hidden";

function mostrarPaginaProtegida() {
    document.documentElement.style.visibility = "";
}

// Solo se cierra la sesión cuando el servidor dice que el token ya no sirve (401)
function irALoginPorAcceso() {
    if (redireccionAccesoEnCurso) return;
    redireccionAccesoEnCurso = true;
    sessionStorage.removeItem("token");
    sessionStorage.removeItem("usuario");
    window.location.replace("../auth/login.html");
}

function usuarioGuardado() {
    try {
        return JSON.parse(sessionStorage.getItem("usuario")) || null;
    } catch {
        return null;
    }
}

// data-required-role="rol" exige ese rol; data-required-permiso="a b" exige al menos uno de esos permisos
// (Admin Super los tiene todos)
function rolPermitido(usuario) {
    const rolRequerido = document.documentElement.dataset.requiredRole;
    const permisosRequeridos = (document.documentElement.dataset.requiredPermiso || "").split(/\s+/).filter(Boolean);
    if (rolRequerido && !(usuario && usuario.rol === rolRequerido)) return false;
    if (!permisosRequeridos.length) return true;
    if (!usuario) return false;
    if (usuario.rol === "admin_super") return true;
    const lista = Array.isArray(usuario.permisos) ? usuario.permisos : [];
    return permisosRequeridos.some(clave => lista.includes(clave));
}

async function validarAccesoProtegido() {
    const validacion = ++validacionAccesoActual;
    const token = sessionStorage.getItem("token");
    if (!token) {
        irALoginPorAcceso();
        return;
    }

    // Si ya se conoce al usuario y su rol sirve, la página se muestra de inmediato
    // y la sesión se confirma con el servidor en segundo plano.
    if (rolPermitido(usuarioGuardado())) mostrarPaginaProtegida();

    let respuesta;
    try {
        respuesta = await fetch(API_GUARD + "/yo", {
            headers: { Authorization: "Bearer " + token },
            cache: "no-store"
        });
    } catch (error) {
        // Servidor apagado, reiniciándose o consulta cancelada al recargar: se conserva la sesión.
        // La página mostrará su propio aviso de conexión.
        if (!paginaSaliendo) console.warn("No se pudo confirmar la sesión con el servidor:", error);
        if (!paginaSaliendo && validacion === validacionAccesoActual) mostrarPaginaProtegida();
        return;
    }
    if (validacion !== validacionAccesoActual || paginaSaliendo) return;

    if (respuesta.status === 401) {
        irALoginPorAcceso();
        return;
    }
    if (!respuesta.ok) {
        console.warn("No se pudo confirmar la sesión (HTTP " + respuesta.status + "). Se conserva la sesión.");
        mostrarPaginaProtegida();
        return;
    }

    const usuario = await respuesta.json().catch(() => null);
    if (!usuario) {
        mostrarPaginaProtegida();
        return;
    }
    if (!rolPermitido(usuario)) {
        window.location.replace("panel.html");
        return;
    }

    sessionStorage.setItem("usuario", JSON.stringify(usuario));
    mostrarPaginaProtegida();
}

window.addEventListener("pageshow", event => {
    if (!event.persisted) return;
    paginaSaliendo = false;
    validarAccesoProtegido();
});

validarAccesoProtegido();
