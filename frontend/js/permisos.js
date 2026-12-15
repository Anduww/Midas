// Permisos de la sesión: los entrega el servidor en /login y /yo y dependen del rol (Usuarios > Roles y permisos).
// Solo deciden qué se muestra: el servidor vuelve a revisar el permiso en cada acción.
(function () {
    function usuarioSesion() {
        try {
            return JSON.parse(sessionStorage.getItem("usuario")) || {};
        } catch {
            return {};
        }
    }

    // true si la sesión tiene al menos uno de los permisos indicados
    window.puedeMidas = function (...claves) {
        const usuario = usuarioSesion();
        if (usuario.rol === "admin_super") return true; // Admin Super siempre lo puede todo
        const lista = Array.isArray(usuario.permisos) ? usuario.permisos : [];
        return claves.some(clave => lista.includes(clave));
    };

    // Quita lo que lleva data-permiso="a b" si la sesión no tiene ninguno de esos permisos
    window.aplicarPermisosMidas = function (raiz = document) {
        raiz.querySelectorAll("[data-permiso]").forEach(elemento => {
            if (!window.puedeMidas(...elemento.dataset.permiso.split(/\s+/))) elemento.remove();
        });
    };
})();
