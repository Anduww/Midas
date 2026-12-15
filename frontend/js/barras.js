// Barras de desplazamiento de MIDAS (ver css/barras.css): al desplazar, la barra del elemento se enciende;
// cuando deja de moverse espera un momento y se apaga poco a poco hasta desaparecer (--barra-alfa baja de 0,85 a 0).
// Se usa una variable en el estilo del elemento (no una clase) para no despertar a quienes vigilan cambios de clase.
(function () {
    const ENCENDIDA = 0.85;
    const ESPERA_MS = 500;      // tiempo quieta antes de empezar a apagarse
    const APAGADO_MS = 700;     // lo que tarda en apagarse del todo
    const estados = new WeakMap(); // elemento -> { reloj, cuadro }
    const suave = t => 1 - Math.pow(1 - t, 3); // empieza rápido y termina lento

    // La barra de la página la pinta Chrome con el estilo del body (y en algunos casos del html): se marcan los dos
    function destinos(elemento) {
        return elemento === document.documentElement ? [document.documentElement, document.body].filter(Boolean) : [elemento];
    }

    function fijar(elemento, alfa) {
        destinos(elemento).forEach(e => {
            if (alfa <= 0) e.style.removeProperty("--barra-alfa");
            else e.style.setProperty("--barra-alfa", alfa.toFixed(3));
        });
    }

    function apagar(elemento, estado) {
        const inicio = performance.now();
        const paso = ahora => {
            const t = Math.min(1, (ahora - inicio) / APAGADO_MS);
            fijar(elemento, ENCENDIDA * (1 - suave(t)));
            estado.cuadro = t < 1 ? requestAnimationFrame(paso) : 0;
        };
        estado.cuadro = requestAnimationFrame(paso);
    }

    document.addEventListener("scroll", evento => {
        const elemento = evento.target === document || evento.target === document.body ? document.documentElement : evento.target;
        if (!(elemento instanceof Element)) return;
        const estado = estados.get(elemento) || {};
        estados.set(elemento, estado);
        cancelAnimationFrame(estado.cuadro);
        clearTimeout(estado.reloj);
        fijar(elemento, ENCENDIDA);
        estado.reloj = setTimeout(() => apagar(elemento, estado), ESPERA_MS);
    }, { capture: true, passive: true });
})();
