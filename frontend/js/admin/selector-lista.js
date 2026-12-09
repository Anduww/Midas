// Lista desplegable propia para selects largos (como el de proyectos).
// La lista nativa del navegador muestra los nombres completos y se sale del recuadro y de la pantalla;
// esta lista toma el ancho del campo, tiene buscador y su alto se ajusta al espacio que queda en la pantalla.
// El <select> original se conserva oculto: el resto del código lo sigue usando igual (value, change, options).
(function () {
    const valorNativo = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
    const indiceNativo = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "selectedIndex");

    // "CÓDIGO | Nombre | Tipo" -> código aparte y el nombre legible
    function partes(texto) {
        const trozos = String(texto || "").split("|").map(t => t.trim()).filter(Boolean);
        if (trozos.length < 2) return { codigo: "", nombre: String(texto || "").trim() };
        return { codigo: trozos[0], nombre: trozos.slice(1).join(" · ") };
    }

    function crear(etiqueta, clase, texto) {
        const el = document.createElement(etiqueta);
        if (clase) el.className = clase;
        if (texto !== undefined) el.textContent = texto;
        return el;
    }

    function mejorar(select, { placeholderBusqueda = "Buscar…", sinResultados = "Sin resultados" } = {}) {
        if (!select || select.dataset.selectorLista) return;
        select.dataset.selectorLista = "1";

        const contenedor = crear("div", "selector-lista");
        const boton = crear("button", "form-select selector-lista-boton");
        boton.type = "button";
        boton.id = select.id + "Boton";
        boton.setAttribute("aria-haspopup", "listbox");
        boton.setAttribute("aria-expanded", "false");
        const textoBoton = crear("span", "selector-lista-texto");
        boton.append(textoBoton);

        const menu = crear("div", "selector-lista-menu");
        menu.hidden = true;
        const buscador = crear("input", "form-control form-control-sm selector-lista-buscar");
        buscador.type = "search";
        buscador.placeholder = placeholderBusqueda;
        buscador.setAttribute("aria-label", placeholderBusqueda);
        const lista = crear("ul", "selector-lista-opciones");
        lista.setAttribute("role", "listbox");
        lista.id = select.id + "Opciones";
        boton.setAttribute("aria-controls", lista.id);
        const vacio = crear("p", "selector-lista-vacio", sinResultados);
        vacio.hidden = true;
        menu.append(buscador, lista, vacio);

        select.parentNode.insertBefore(contenedor, select);
        contenedor.append(select, boton, menu);
        select.classList.add("selector-lista-nativo");
        select.tabIndex = -1;
        select.setAttribute("aria-hidden", "true");
        const etiqueta = document.querySelector('label[for="' + select.id + '"]');
        if (etiqueta) etiqueta.htmlFor = boton.id;

        let activa = -1;
        const visibles = () => [...lista.children].filter(li => !li.hidden);

        function refrescarBoton() {
            const op = select.options[select.selectedIndex];
            const { codigo, nombre } = partes(op ? op.textContent : "");
            textoBoton.replaceChildren();
            if (codigo) textoBoton.append(crear("span", "selector-lista-codigo", codigo));
            textoBoton.append(crear("span", "selector-lista-nombre", nombre));
            boton.title = op ? op.textContent : "";
        }

        function pintarOpciones() {
            lista.replaceChildren(...[...select.options].map((op, i) => {
                const { codigo, nombre } = partes(op.textContent);
                const li = crear("li", "selector-lista-opcion");
                li.setAttribute("role", "option");
                li.setAttribute("aria-selected", String(i === select.selectedIndex));
                li.dataset.indice = i;
                li.title = op.textContent;
                if (codigo) li.append(crear("span", "selector-lista-codigo", codigo));
                li.append(crear("span", "selector-lista-nombre", nombre));
                li.addEventListener("mousedown", evento => evento.preventDefault());
                li.addEventListener("click", () => elegir(i));
                return li;
            }));
        }

        function marcar(indice) {
            const items = visibles();
            items.forEach(li => li.classList.remove("activa"));
            activa = Math.max(0, Math.min(indice, items.length - 1));
            if (items[activa]) { items[activa].classList.add("activa"); items[activa].scrollIntoView({ block: "nearest" }); }
        }

        function filtrar() {
            const texto = buscador.value.trim().toLocaleLowerCase("es");
            [...lista.children].forEach(li => { li.hidden = Boolean(texto) && !li.title.toLocaleLowerCase("es").includes(texto); });
            vacio.hidden = visibles().length > 0;
            marcar(0);
        }

        // El alto se ajusta al espacio libre: hacia abajo si cabe, si no hacia arriba
        function ubicar() {
            const caja = boton.getBoundingClientRect();
            const abajo = window.innerHeight - caja.bottom - 12;
            const arriba = caja.top - 12;
            const haciaArriba = abajo < 220 && arriba > abajo;
            menu.classList.toggle("hacia-arriba", haciaArriba);
            menu.style.maxHeight = Math.max(160, Math.min(380, haciaArriba ? arriba : abajo)) + "px";
        }

        function abrir() {
            if (!menu.hidden) return;
            pintarOpciones();
            buscador.value = "";
            filtrar();
            menu.hidden = false;
            boton.setAttribute("aria-expanded", "true");
            ubicar();
            const elegida = [...lista.children].findIndex(li => Number(li.dataset.indice) === select.selectedIndex);
            marcar(elegida < 0 ? 0 : elegida);
            buscador.focus();
        }

        function cerrar(devolverFoco) {
            if (menu.hidden) return;
            menu.hidden = true;
            boton.setAttribute("aria-expanded", "false");
            if (devolverFoco) boton.focus();
        }

        function elegir(indice) {
            const cambio = indice !== select.selectedIndex;
            indiceNativo.set.call(select, indice);
            refrescarBoton();
            cerrar(true);
            if (cambio) select.dispatchEvent(new Event("change", { bubbles: true }));
        }

        boton.addEventListener("click", () => (menu.hidden ? abrir() : cerrar(false)));
        boton.addEventListener("keydown", evento => {
            if (["ArrowDown", "ArrowUp", "Enter", " "].includes(evento.key)) { evento.preventDefault(); abrir(); }
        });
        buscador.addEventListener("input", filtrar);
        buscador.addEventListener("keydown", evento => {
            if (evento.key === "ArrowDown") { evento.preventDefault(); marcar(activa + 1); }
            else if (evento.key === "ArrowUp") { evento.preventDefault(); marcar(activa - 1); }
            else if (evento.key === "Enter") { evento.preventDefault(); const li = visibles()[activa]; if (li) elegir(Number(li.dataset.indice)); }
            else if (evento.key === "Escape") { evento.preventDefault(); cerrar(true); }
            else if (evento.key === "Tab") cerrar(false);
        });
        document.addEventListener("mousedown", evento => { if (!contenedor.contains(evento.target)) cerrar(false); });
        window.addEventListener("resize", () => { if (!menu.hidden) ubicar(); });

        // Si el código cambia el valor o las opciones, el botón se actualiza solo
        Object.defineProperty(select, "value", {
            configurable: true,
            get() { return valorNativo.get.call(this); },
            set(v) { valorNativo.set.call(this, v); refrescarBoton(); }
        });
        Object.defineProperty(select, "selectedIndex", {
            configurable: true,
            get() { return indiceNativo.get.call(this); },
            set(v) { indiceNativo.set.call(this, v); refrescarBoton(); }
        });
        select.addEventListener("change", refrescarBoton);
        new MutationObserver(() => { refrescarBoton(); if (!menu.hidden) { pintarOpciones(); filtrar(); } })
            .observe(select, { childList: true, subtree: true, characterData: true });
        refrescarBoton();
    }

    window.mejorarSelectorLista = mejorar;
    document.addEventListener("DOMContentLoaded", () => {
        mejorar(document.getElementById("selProyecto"), { placeholderBusqueda: "Buscar proyecto o código", sinResultados: "Ningún proyecto coincide" });
    });
})();
