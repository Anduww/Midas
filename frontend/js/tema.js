// Tema claro u oscuro de MIDAS. Se carga en el <head> para aplicar el tema antes de pintar la página.
// La preferencia queda guardada en el navegador (localStorage "midas.tema").
// Cualquier elemento con [data-cambiar-tema] alterna el tema al pulsarlo.
(function () {
    const CLAVE = "midas.tema";
    const raiz = document.documentElement;
    const TEXTOS = {
        es: { claro: "Tema claro", oscuro: "Tema oscuro" },
        en: { claro: "Light theme", oscuro: "Dark theme" },
        pt: { claro: "Tema claro", oscuro: "Tema escuro" }
    };
    // Logos con letras blancas: en el tema claro se usa su versión oscura
    const LOGOS = { "sonda.svg": "sonda-claro.svg", "midas-horizontal.svg": "midas-horizontal-claro.svg" };

    const temaGuardado = () => (localStorage.getItem(CLAVE) === "claro" ? "claro" : "oscuro");

    function cambiarLogos(tema) {
        document.querySelectorAll("img[src]").forEach(img => {
            const original = img.dataset.logoOriginal || img.getAttribute("src");
            const archivo = Object.keys(LOGOS).find(nombre => original.includes("/" + nombre) || original.startsWith(nombre));
            if (!archivo) return;
            img.dataset.logoOriginal = original;
            img.setAttribute("src", tema === "claro" ? original.replace(archivo, LOGOS[archivo]) : original);
        });
    }

    function actualizarBotones(tema) {
        const idioma = TEXTOS[localStorage.getItem("midas.idioma")] ? localStorage.getItem("midas.idioma") : "es";
        // El botón ofrece el tema contrario al actual
        const siguiente = tema === "claro" ? "oscuro" : "claro";
        document.querySelectorAll("[data-cambiar-tema]").forEach(boton => {
            const icono = boton.querySelector("i");
            const texto = boton.querySelector("[data-tema-texto]");
            if (icono) icono.className = "bi " + (siguiente === "claro" ? "bi-sun" : "bi-moon-stars") + " me-2";
            if (texto) texto.textContent = TEXTOS[idioma][siguiente];
            boton.setAttribute("aria-pressed", String(tema === "claro"));
        });
    }

    function aplicar(tema) {
        raiz.dataset.tema = tema;
        raiz.setAttribute("data-bs-theme", tema === "claro" ? "light" : "dark");
        if (document.readyState !== "loading") {
            cambiarLogos(tema);
            actualizarBotones(tema);
        }
    }

    window.cambiarTemaMidas = function () {
        const nuevo = temaGuardado() === "claro" ? "oscuro" : "claro";
        localStorage.setItem(CLAVE, nuevo);
        aplicar(nuevo);
    };
    // Para que el texto del botón siga al idioma del Resumen
    window.actualizarTextoTemaMidas = () => actualizarBotones(temaGuardado());

    aplicar(temaGuardado());
    document.addEventListener("DOMContentLoaded", () => {
        cambiarLogos(temaGuardado());
        actualizarBotones(temaGuardado());
        document.addEventListener("click", evento => {
            if (evento.target.closest("[data-cambiar-tema]")) window.cambiarTemaMidas();
        });
    });
    // Si se cambia el tema en otra pestaña, esta también se actualiza
    window.addEventListener("storage", evento => {
        if (evento.key === CLAVE) aplicar(temaGuardado());
    });
})();
