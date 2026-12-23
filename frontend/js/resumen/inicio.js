const API_INICIO = window.MIDAS_API || "http://localhost:3000";
const INTERVALO_ACTUALIZACION_RESUMEN = 15 * 60 * 1000;
const tokenInicio = sessionStorage.getItem("token");
const usuarioInicio = JSON.parse(sessionStorage.getItem("usuario") || "{}");
const claveCacheResumen = "midas.resumen." + (usuarioInicio.id || usuarioInicio.email || "usuario");
const DURACION_DESLIZAMIENTO = 1400;
let resumenCargando = false;
let ultimaCarga = 0;
const categoriasResumen = [
    { clave: "horas", patrones: /\bhoras?\b|\btiempo ahorrado\b/ },
    { clave: "playbooks", patrones: /\bplaybooks?\b/ },
    { clave: "ejecuciones", patrones: /\bejecuciones?\b|\bruns?\b/ },
    { clave: "ahorro", patrones: /\bahorro\b|\bsavings?\b/ }
];
const transicionInicio = document.documentElement.classList.contains("transicion-entrada");
const duracionTransicionInicioMs = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 120 : 650;
let salidaEnCurso = false;

// Lo último que se pintó, para volver a pintarlo al cambiar de idioma o de moneda sin pedir nada al servidor
const estado = {
    metricas: null,
    proyectosPrisma: null,
    horas: undefined,
    mesSeleccionado: "",
    meses: new Map(), // "2026-01" -> { cargando, error, actual, anterior }
    tiposCambio: null,
    inicioContador: null,
    ejecucionesPrisma: null,
    ejecucionesMes: null, // resumen del mes en curso por iniciativa (Detalle por ejecución), para el Detalle por iniciativa
    estadoClave: null,
    estadoDatos: {}
};

if (!tokenInicio) window.location.replace("../auth/login.html");

// ---------- Idioma y moneda ----------
let idioma = Object.hasOwn(IDIOMAS_RESUMEN, localStorage.getItem("midas.idioma")) ? localStorage.getItem("midas.idioma") : "es";
let moneda = MONEDAS_RESUMEN.some(m => m.codigo === localStorage.getItem("midas.moneda")) ? localStorage.getItem("midas.moneda") : "USD";

function t(clave, datos = {}) {
    const texto = TEXTOS_RESUMEN[idioma][clave] ?? TEXTOS_RESUMEN.es[clave] ?? clave;
    return texto.replace(/\{(\w+)\}/g, (_, nombre) => datos[nombre] ?? "");
}

function locale() {
    return IDIOMAS_RESUMEN[idioma].locale;
}

// Si todavía no llegó la tasa de la moneda elegida, se muestra en dólares
function monedaEfectiva() {
    return estado.tiposCambio?.tasas?.[moneda] ? moneda : "USD";
}

function convertir(valorUsd) {
    const tasa = estado.tiposCambio?.tasas?.[monedaEfectiva()] || 1;
    return valorUsd * tasa;
}

function prefijoMoneda() {
    const codigo = monedaEfectiva();
    return codigo === "USD" ? "US$" : codigo;
}

function formatoNumero(valor, decimales = 2) {
    if (valor === null || valor === undefined || !Number.isFinite(Number(valor))) return "—";
    return Number(valor).toLocaleString(locale(), { maximumFractionDigits: decimales });
}

// Recibe dólares y los muestra en la moneda elegida
function formatoMoneda(valorUsd, decimalesFijos = false) {
    if (valorUsd === null || valorUsd === undefined || !Number.isFinite(Number(valorUsd))) return "—";
    return prefijoMoneda() + " " + Number(convertir(valorUsd)).toLocaleString(locale(), {
        minimumFractionDigits: decimalesFijos ? 2 : 0,
        maximumFractionDigits: 2
    });
}

function formatoCategoria(clave, valor) {
    if (clave === "ahorro") return formatoMoneda(valor);
    return formatoNumero(valor) + (clave === "horas" ? " h" : "");
}

// Recibe el número ya convertido (si es ahorro)
function formatoCompacto(clave, valor) {
    return (clave === "ahorro" ? prefijoMoneda() + " " : "") + new Intl.NumberFormat(locale(), {
        notation: "compact",
        maximumFractionDigits: 1
    }).format(valor) + (clave === "horas" ? " h" : "");
}

function formatoHora(fecha) {
    return new Date(fecha).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
}

function aplicarTextosFijos() {
    document.documentElement.lang = idioma;
    document.querySelectorAll("[data-i18n]").forEach(el => { el.textContent = t(el.dataset.i18n); });
    if (window.actualizarTextoTemaMidas) window.actualizarTextoTemaMidas();
    document.querySelectorAll("[data-i18n-aria]").forEach(el => el.setAttribute("aria-label", t(el.dataset.i18nAria)));
    document.querySelectorAll("[data-i18n-title]").forEach(el => { el.title = t(el.dataset.i18nTitle); });
    document.getElementById("rolUsuario").textContent =
        TEXTOS_RESUMEN[idioma]["rol_" + usuarioInicio.rol] ? t("rol_" + usuarioInicio.rol) : usuarioInicio.rol || "";
}

function actualizarNotaTasa() {
    const tasa = estado.tiposCambio?.tasas?.[moneda];
    document.getElementById("textoMoneda").textContent = moneda;
    document.getElementById("textoTasa").textContent = moneda === "USD" ? t("monedaBase")
        : "1 US$ = " + (tasa ? numeroTasa(tasa) : "—");
    const nota = document.getElementById("notaTasaCambio");
    if (moneda === "USD") {
        nota.textContent = "";
        return;
    }
    const tipos = estado.tiposCambio;
    if (!tipos?.tasas?.[moneda]) {
        nota.textContent = t("tasaNoDisponible");
        return;
    }
    const valor = moneda + " " + Number(tipos.tasas[moneda]).toLocaleString(locale(), { maximumFractionDigits: 2 });
    const detalle = (tipos.detalle || []).find(d => d.moneda === moneda);
    nota.textContent = t("tasaCambio", {
        valor,
        fecha: detalle ? new Date(detalle.actualizado_en).toLocaleDateString(locale(), { dateStyle: "medium" }) : "—"
    });
}

// ---------- Moneda y tipos de cambio: todo dentro del selector de moneda ----------
// Se elige la moneda viendo su valor frente al dólar; los administradores tienen el enlace
// a la página "Editar tipos de cambio" (tipos-cambio.html).
const puedeEditarTasas = puedeMidas("tipos_cambio.editar");

const numeroTasa = valor => Number(valor).toLocaleString(locale(), { maximumFractionDigits: 2 });

function nombresDeMoneda(codigo, paises) {
    const nombresMoneda = new Intl.DisplayNames([locale()], { type: "currency" });
    const nombresPais = new Intl.DisplayNames([locale()], { type: "region" });
    return { nombre: codigo + " · " + nombresMoneda.of(codigo), paises: paises.map(pais => nombresPais.of(pais)).join(", ") };
}

function pintarMonedas() {
    // Los tipos de cambio salen de la API: todos pueden ver de dónde salió cada valor
    document.getElementById("btnEditarTasas").hidden = false;
    document.getElementById("notaSoloAdmin").hidden = true;
    document.getElementById("textoMonedaBase").textContent = t("monedaBaseTitulo");
    const tipos = estado.tiposCambio;

    // Lista para elegir la moneda
    document.getElementById("listaMonedas").replaceChildren(...MONEDAS_RESUMEN.map(({ codigo, paises }) => {
        const textos = nombresDeMoneda(codigo, paises);
        const opcion = crear("button", "moneda-opcion" + (codigo === moneda ? " activa" : ""));
        opcion.type = "button";
        opcion.setAttribute("role", "option");
        opcion.setAttribute("aria-selected", String(codigo === moneda));
        const nombre = crear("span", "moneda-opcion-nombre", textos.nombre);
        nombre.append(crear("small", "", textos.paises));
        const tasa = tipos?.tasas?.[codigo];
        const valor = crear("span", "moneda-opcion-tasa", codigo === "USD" ? t("monedaBase") : tasa ? numeroTasa(tasa) : "—");
        opcion.append(nombre, valor);
        opcion.addEventListener("click", () => {
            moneda = codigo;
            localStorage.setItem("midas.moneda", moneda);
            bootstrap.Dropdown.getOrCreateInstance(document.getElementById("botonMoneda")).hide();
            repintar();
        });
        return opcion;
    }));
}

// Vuelve a pintar todo con el idioma y la moneda actuales
function repintar() {
    aplicarTextosFijos();
    pintarIdiomas();
    mostrarVista(false);
    if (estado.estadoClave) actualizarEstadoResumen(estado.estadoClave, estado.estadoDatos);
    if (estado.metricas) actualizarIndicadores(estado.metricas, estado.proyectosPrisma, estado.horas);
    actualizarNotaTasa();
    pintarMonedas();
}

// Idiomas disponibles: se elige en la ventana «Idioma» del menú del perfil
const LISTA_IDIOMAS = [
    { codigo: "es", nombre: "Español", sigla: "ES" },
    { codigo: "en", nombre: "English", sigla: "EN" },
    { codigo: "pt", nombre: "Português", sigla: "PT" }
];

function pintarIdiomas() {
    document.getElementById("idiomaActualTexto").textContent = LISTA_IDIOMAS.find(i => i.codigo === idioma)?.nombre || "";
    document.getElementById("listaIdiomas").replaceChildren(...LISTA_IDIOMAS.map(({ codigo, nombre, sigla }) => {
        const opcion = crear("button", "moneda-opcion" + (codigo === idioma ? " activa" : ""));
        opcion.type = "button";
        opcion.setAttribute("role", "option");
        opcion.setAttribute("aria-selected", String(codigo === idioma));
        opcion.append(crear("span", "moneda-opcion-nombre", nombre), crear("span", "moneda-opcion-tasa", sigla));
        opcion.addEventListener("click", () => {
            idioma = codigo;
            localStorage.setItem("midas.idioma", idioma);
            bootstrap.Modal.getOrCreateInstance(document.getElementById("modalIdioma")).hide();
            repintar();
        });
        return opcion;
    }));
}
pintarIdiomas();

async function cargarTiposCambio() {
    try {
        const respuesta = await fetch(API_INICIO + "/tipos-cambio", { headers: { Authorization: "Bearer " + tokenInicio } });
        if (!respuesta.ok) throw new Error("error " + respuesta.status);
        estado.tiposCambio = await respuesta.json();
    } catch (error) {
        console.warn("No se pudieron cargar los tipos de cambio:", error);
    }
    repintar();
}

// ---------- Usuario y salida ----------
document.getElementById("nombreUsuario").textContent = usuarioInicio.nombre || "";
document.getElementById("inicialesUsuario").textContent = String(usuarioInicio.nombre || "?").trim().split(/\s+/).slice(0, 2)
    .map(parte => parte.charAt(0).toLocaleUpperCase("es")).join("") || "?";
const btnPanelAdministracion = document.getElementById("btnPanelAdministracion");
if (!puedeMidas("panel.ver", "usuarios.gestionar", "roles.editar", "actividad.ver")) {
    btnPanelAdministracion.hidden = true;
} else {
    btnPanelAdministracion.addEventListener("click", () => {
        sessionStorage.setItem("midas.transicionAdmin", "1");
    });
}
document.getElementById("btnSalir").addEventListener("click", () => {
    if (salidaEnCurso) return;
    salidaEnCurso = true;
    sessionStorage.removeItem("token");
    sessionStorage.removeItem("usuario");
    document.getElementById("transicionInicioTitulo").textContent = t("transCerrando");
    document.getElementById("transicionInicioMensaje").textContent = t("transHastaPronto");
    document.documentElement.classList.add("transicion-entrada");
    window.setTimeout(() => {
        window.location.replace("../auth/login.html");
    }, duracionTransicionInicioMs);
});

// ---------- Vistas ----------
const vistas = {
    ejecutivo: ["navGlobal", "subGlobal"],
    resultados: ["navIniciativa", "subIniciativa"],
    ejecuciones: ["navEjecucion", "subEjecucion"],
    anual: ["navAnual", "subAnual"]
};

function mostrarVista(subir = true) {
    const clave = window.location.hash.slice(1);
    const vista = Object.hasOwn(vistas, clave) ? clave : "ejecutivo";
    Object.keys(vistas).forEach(nombre => {
        document.getElementById("vista-" + nombre).hidden = nombre !== vista;
    });
    document.querySelectorAll("[data-vista]").forEach(enlace => {
        if (enlace.dataset.vista === vista) enlace.setAttribute("aria-current", "page");
        else enlace.removeAttribute("aria-current");
    });
    document.getElementById("tituloVista").textContent = t(vistas[vista][0]);
    document.getElementById("subtituloVista").textContent = t(vistas[vista][1]);
    if (subir) window.scrollTo({ top: 0, behavior: "instant" });
    actualizarCarruseles();
    if (vista === "resultados") requestAnimationFrame(ajustarAltoIniciativas);
    if (vista === "ejecutivo") requestAnimationFrame(ajustarAltoComparaciones);
    if (vista === "anual") cargarAnual();
    // El detalle de ejecuciones se pide solo al abrir su vista
    if (vista === "ejecuciones") {
        if (ejecuciones.datos && !subir) pintarEjecuciones();
        else cargarEjecuciones();
        requestAnimationFrame(ajustarAltoEjecuciones);
    }
}

// Carruseles sin fin: siempre avanzan hacia adelante. Cada paso desplaza las tarjetas y la que sale pasa al final.
// El movimiento automático se detiene con el puntero o el foco encima y si el sistema pide reducir el movimiento.
const movimientoReducido = window.matchMedia("(prefers-reduced-motion: reduce)");
const carruseles = [...document.querySelectorAll("[data-carrusel]")].map(raiz => {
    const pista = raiz.querySelector(".carrusel-pista");
    const puntos = raiz.querySelector(".carrusel-puntos");
    const separacion = () => parseFloat(getComputedStyle(pista).columnGap) || 0;
    let moviendo = false;
    let ultimoPaso = Date.now();

    const actualizar = () => {
        const tarjetas = [...pista.children];
        if (!tarjetas.length) return;
        tarjetas.forEach((tarjeta, indice) => { tarjeta.dataset.indice ??= indice; });
        const ancho = tarjetas.reduce((total, t) => total + t.offsetWidth + separacion(), -separacion());
        raiz.toggleAttribute("data-fijo", ancho <= pista.clientWidth + 2);
        if (puntos.childElementCount !== tarjetas.length) {
            puntos.replaceChildren(...tarjetas.map(() => document.createElement("span")));
        }
        [...puntos.children].forEach((punto, indice) =>
            punto.classList.toggle("activo", indice === Number(pista.firstElementChild.dataset.indice)));
    };

    const mover = async sentido => {
        if (moviendo || raiz.hasAttribute("data-fijo") || !pista.clientWidth || !pista.firstElementChild) return;
        moviendo = true;
        ultimoPaso = Date.now();
        const paso = pista.firstElementChild.offsetWidth + separacion();
        if (sentido < 0) pista.prepend(pista.lastElementChild);
        const primera = pista.firstElementChild;
        const cuadros = [{ transform: "none" }, { transform: "translateX(" + -paso + "px)" }];
        if (sentido < 0) cuadros.reverse();
        const animaciones = [...pista.children].map(tarjeta => tarjeta.animate(cuadros, {
            duration: movimientoReducido.matches ? 0 : DURACION_DESLIZAMIENTO,
            easing: "cubic-bezier(.45, 0, .2, 1)",
            fill: "forwards"
        }));
        await Promise.allSettled(animaciones.map(animacion => animacion.finished));
        // Si los datos se volvieron a pintar durante el movimiento, la tarjeta ya no está en la pista
        if (sentido > 0 && primera.parentNode === pista) pista.append(primera);
        animaciones.forEach(animacion => animacion.cancel());
        moviendo = false;
        actualizar();
    };

    raiz.querySelectorAll("[data-mover]").forEach(flecha =>
        flecha.addEventListener("click", () => mover(Number(flecha.dataset.mover))));
    pista.addEventListener("keydown", evento => {
        const sentido = { ArrowRight: 1, ArrowLeft: -1 }[evento.key];
        if (!sentido) return;
        evento.preventDefault();
        mover(sentido);
    });
    let inicioX = null;
    pista.addEventListener("pointerdown", evento => { inicioX = evento.clientX; });
    window.addEventListener("pointerup", evento => {
        if (inicioX === null) return;
        const distancia = evento.clientX - inicioX;
        inicioX = null;
        if (Math.abs(distancia) > 40) mover(distancia < 0 ? 1 : -1);
    });
    window.addEventListener("pointercancel", () => { inicioX = null; });
    window.setInterval(() => {
        if (movimientoReducido.matches || document.hidden || inicioX !== null || pista.matches(":hover") ||
            raiz.querySelector(".carrusel-pista:focus-visible, [data-mover]:focus-visible")) return;
        if (Date.now() - ultimoPaso >= Number(raiz.dataset.intervalo)) mover(1);
    }, 250);
    new ResizeObserver(actualizar).observe(pista);
    return actualizar;
});

function actualizarCarruseles() {
    carruseles.forEach(actualizar => actualizar());
}

window.addEventListener("hashchange", () => mostrarVista());

// ---------- Utilidades ----------
function crear(etiqueta, clase, texto) {
    const elemento = document.createElement(etiqueta);
    if (clase) elemento.className = clase;
    if (texto !== undefined) elemento.textContent = texto;
    return elemento;
}

const estilosCategoria = {
    ahorro: { icono: "bi-cash-coin", aro: "" },
    horas: { icono: "bi-clock-history", aro: " aro-verde" },
    ejecuciones: { icono: "bi-play", aro: "" },
    playbooks: { icono: "bi-diagram-3", aro: " aro-morado" }
};

function crearAro(clave, iconoDefecto) {
    const estilo = estilosCategoria[clave] || { icono: iconoDefecto, aro: "" };
    const aro = crear("span", "aro" + estilo.aro);
    aro.setAttribute("aria-hidden", "true");
    aro.append(crear("i", "bi " + estilo.icono));
    return aro;
}

// Número de la métrica, o null si no se pudo calcular
function valorDe(metrica) {
    if (metrica.error || metrica.valor === null || metrica.valor === undefined) return null;
    return Number.isFinite(Number(metrica.valor)) ? Number(metrica.valor) : null;
}

function sumaCompleta(valores) {
    return valores.every(valor => valor !== null && Number.isFinite(valor))
        ? valores.reduce((total, valor) => total + valor, 0)
        : null;
}

function mostrarErrorInicio(mensaje) {
    const aviso = document.getElementById("avisoError");
    aviso.textContent = mensaje;
    aviso.hidden = false;
}

function actualizarEstadoResumen(clave, datos = {}) {
    estado.estadoClave = clave;
    estado.estadoDatos = datos;
    const textoDatos = datos.hora ? { hora: formatoHora(datos.hora) } : {};
    document.getElementById("estadoResumen").textContent = clave ? t(clave, textoDatos) : "";
}

function datosProyecto(nombre, pais) {
    if (!nombre) return { numero: "", nombre: t("sinProyecto"), pais: pais || "" };
    const partes = nombre.split("|").map(parte => parte.trim()).filter(Boolean);
    const numero = partes[0].match(/^\d+/);
    return {
        numero: numero ? numero[0] : "",
        codigo: partes.length < 2 ? "" : partes[0],
        nombre: partes.length < 2 ? nombre.trim() : partes[1],
        pais: pais || ""
    };
}

function claveDeProyecto(metrica) {
    const nombre = metrica.proyecto_nombre ? datosProyecto(metrica.proyecto_nombre).nombre
        .trim()
        .replace(/\s+/g, " ")
        .toLocaleLowerCase("es") : "";
    if (nombre) return "nombre:" + nombre;
    return "id:" + String(metrica.proyecto_id || "sin-proyecto");
}

// Cada texto se evalúa por separado: el grupo y el nombre mandan sobre la descripción
// (si no, "Horas estimadas x 25 US$ la hora" convertía un ahorro en horas)
function categoriaDeMetrica(metrica) {
    const textos = [metrica.grupo_global_nombre, metrica.nombre, metrica.grupo_global_descripcion, metrica.descripcion];
    for (const texto of textos.filter(Boolean)) {
        const categoria = categoriasResumen.find(c => c.patrones.test(String(texto).toLocaleLowerCase()));
        if (categoria) return categoria;
    }
    return undefined;
}

function claveGrupo(metrica) {
    const nombre = metrica.grupo_global_nombre || metrica.nombre;
    return metrica.grupo_global_id
        ? "grupo:" + metrica.grupo_global_id
        : "nombre:" + String(nombre || "").trim().toLocaleLowerCase();
}

function agruparMetricasGlobales(metricas) {
    const grupos = new Map();
    metricas.filter(metrica => metrica.tipo_resultado === "global").forEach(metrica => {
        const clave = claveGrupo(metrica);
        if (!grupos.has(clave)) {
            grupos.set(clave, {
                nombre: metrica.grupo_global_nombre || metrica.nombre,
                descripcion: metrica.grupo_global_descripcion || "",
                metricas: []
            });
        }
        grupos.get(clave).metricas.push(metrica);
    });

    return [...grupos.values()].map(grupo => {
        const valor = sumaCompleta(grupo.metricas.map(valorDe));
        return {
            nombre: grupo.nombre,
            descripcion: grupo.descripcion || grupo.metricas.map(metrica => metrica.descripcion).filter(Boolean).join(" "),
            valor,
            error: valor === null ? t("errorGrupo") : null
        };
    }).sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}

// ---------- Detalle global ----------
// Una tarjeta por grupo Global (suma) y una por métrica Única (sin sumar)
function pintarTotalesGlobales(globales, unicas) {
    const pista = document.getElementById("resultadosGlobalesTotales");
    pista.replaceChildren();
    // Sin otras métricas que mostrar, el carrusel no aparece
    pista.closest(".carrusel").hidden = !globales.length && !unicas.length;
    const tarjetas = [
        ...globales.map(grupo => ({ ...grupo, clave: categoriaDeMetrica(grupo)?.clave, tipo: t("tipoGlobal") })),
        ...unicas.map(metrica => ({
            ...metrica,
            valor: valorDe(metrica),
            error: valorDe(metrica) === null ? metrica.error || t("sinDatoDisponible") : null,
            clave: null, // una Única puede combinar unidades: se muestra el número sin asignarle una
            tipo: t("tipoUnica"),
            proyecto: datosProyecto(metrica.proyecto_nombre).nombre
        }))
    ];
    if (!tarjetas.length) {
        pista.append(crear("p", "vacio", t("sinTarjetas")));
        return;
    }
    tarjetas.forEach(datos => {
        const tarjeta = crear("article", "panel metrica-tarjeta");
        const texto = crear("div");
        texto.append(
            datos.error
                ? crear("div", "metrica-valor metrica-valor-vacio", t("noDisponible"))
                : crear("div", "metrica-valor", formatoCategoria(datos.clave, datos.valor)),
            crear("div", "metrica-nombre", datos.nombre + (datos.proyecto ? " · " + datos.proyecto : ""))
        );
        tarjeta.title = [datos.nombre, datos.tipo, datos.proyecto, datos.descripcion, datos.error].filter(Boolean).join("\n");
        const estilo = estilosCategoria[datos.clave] || { icono: "bi-graph-up-arrow", aro: "" };
        const icono = crear("i", "bi " + estilo.icono + " metrica-icono" + estilo.aro);
        icono.setAttribute("aria-hidden", "true");
        tarjeta.append(icono, texto);
        pista.append(tarjeta);
    });
}

// Aporte de cada iniciativa al detalle global: las mismas métricas Globales que los totales, ordenadas por ahorro
function pintarTablaProyectos(metricas) {
    const marco = document.getElementById("tablaProyectos");
    marco.replaceChildren();
    const filas = agruparMetricasPorProyecto(metricas.filter(m => m.tipo_resultado === "global")).map(proyecto => {
        const totales = { ejecuciones: null, horas: null, ahorro: null };
        proyecto.metricas.forEach(metrica => {
            const clave = categoriaDeMetrica(metrica)?.clave;
            const valor = valorDe(metrica);
            if (clave in totales && valor !== null) totales[clave] = (totales[clave] || 0) + valor;
        });
        return { nombre: datosProyecto(proyecto.nombre).nombre, ...totales };
    }).filter(fila => fila.ejecuciones !== null || fila.horas !== null || fila.ahorro !== null)
        .sort((a, b) => (b.ahorro ?? -Infinity) - (a.ahorro ?? -Infinity) || (b.ejecuciones ?? -1) - (a.ejecuciones ?? -1));
    if (!filas.length) {
        marco.append(crear("p", "vacio", t("sinTabla")));
        return;
    }
    const totalAhorro = filas.reduce((total, fila) => total + Math.max(0, fila.ahorro || 0), 0);
    const tabla = crear("table", "tabla-proyectos");
    const cabecera = crear("tr");
    [[t("colIniciativa"), ""], [t("colAhorro", { moneda: prefijoMoneda() }), ""], [t("colAporte"), "col-aporte"],
        [t("colAhorroHH"), "col-secundaria"], [t("colEjecuciones"), "col-terciaria"]].forEach(([titulo, clase]) => {
        const celda = crear("th", clase, titulo);
        celda.scope = "col";
        cabecera.append(celda);
    });
    const thead = crear("thead");
    thead.append(cabecera);
    const cuerpo = crear("tbody");
    filas.forEach(fila => {
        const tr = crear("tr");
        const nombre = crear("th", "", fila.nombre);
        nombre.scope = "row";
        nombre.title = fila.nombre;
        const aporte = crear("td", "col-aporte");
        if (totalAhorro > 0 && fila.ahorro !== null) {
            const porcentaje = Math.max(0, fila.ahorro) / totalAhorro * 100;
            const barra = crear("span", "aporte-barra");
            barra.style.setProperty("--ancho", porcentaje + "%");
            aporte.append(crear("span", "aporte-texto", formatoNumero(porcentaje, 1) + " %"), barra);
        } else {
            aporte.textContent = "—";
        }
        tr.append(nombre, crear("td", "", fila.ahorro === null ? "—" : formatoNumero(convertir(fila.ahorro))), aporte,
            crear("td", "col-secundaria", formatoNumero(fila.horas)), crear("td", "col-terciaria", formatoNumero(fila.ejecuciones, 0)));
        cuerpo.append(tr);
    });
    tabla.append(thead, cuerpo);
    marco.append(tabla);
}

function agruparMetricasPorProyecto(metricas) {
    const proyectos = new Map();
    metricas.forEach(metrica => {
        const clave = claveDeProyecto(metrica);
        if (!proyectos.has(clave)) {
            proyectos.set(clave, {
                nombre: metrica.proyecto_nombre,
                pais: metrica.pais_nombre,
                metricas: []
            });
        }
        proyectos.get(clave).metricas.push(metrica);
    });
    return [...proyectos.values()].sort((a, b) =>
        (a.nombre || "").localeCompare(b.nombre || "", "es"));
}

// ---------- Detalle por iniciativa ----------
// ---------- Detalle por iniciativa: lista para buscar y elegir + panel con el detalle de la elegida ----------
const vistaIniciativas = { seleccion: null, texto: "", pais: "", orden: "ahorro", metricas: [] };

// Resultados de una iniciativa agrupados: cifra principal, datos rápidos y el resto
function resumenIniciativa(proyecto) {
    const datos = datosProyecto(proyecto.nombre, proyecto.pais);
    const grupos = new Map();
    const sueltas = [];
    proyecto.metricas.forEach(metrica => {
        if (metrica.tipo_resultado && metrica.tipo_resultado !== "global") {
            sueltas.push({ nombre: metrica.nombre, valor: valorDe(metrica), categoria: categoriaDeMetrica(metrica)?.clave, error: metrica.error });
            return;
        }
        const clave = claveGrupo(metrica);
        if (!grupos.has(clave)) grupos.set(clave, { nombre: metrica.grupo_global_nombre || metrica.nombre, metricas: [] });
        grupos.get(clave).metricas.push(metrica);
    });
    const resultados = [...[...grupos.values()].map(grupo => {
        const valor = sumaCompleta(grupo.metricas.map(valorDe));
        return { nombre: grupo.nombre, valor, categoria: categoriaDeMetrica(grupo.metricas[0])?.clave,
            error: valor === null ? t("errorGrupo") : null };
    }), ...sueltas].sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
    // Cifra principal: el ahorro mensual de la iniciativa (o su primer ahorro)
    const ahorros = resultados.filter(r => r.categoria === "ahorro");
    const principal = ahorros.find(r => /mensual|mes|month|mensal/i.test(r.nombre)) || ahorros[0] || null;
    // Datos rápidos: lo que hicieron sus ejecuciones en el mes en curso (Detalle por ejecución)
    const mes = (estado.ejecucionesMes?.por_iniciativa || []).find(f => datos.codigo && f.codigo === datos.codigo.toUpperCase());
    // Sin ejecuciones en el mes: en vez de cifras en cero se dice cuándo corrió por última vez
    const sinEjecuciones = Boolean(estado.ejecucionesMes && !mes);
    const ultimoMes = datos.codigo ? estado.ejecucionesMes?.ultimo_mes?.[datos.codigo.toUpperCase()] || null : null;
    const rapidos = estado.ejecucionesMes && !sinEjecuciones ? [
        { icono: "bi-cash-coin", etiqueta: t("ahorroEjecucionesMes"), valor: mes?.ahorro ?? 0, categoria: "ahorro" },
        { icono: "bi-person-check", etiqueta: t("ejecHorasMes"), valor: mes?.horas ?? 0, categoria: "horas" },
        { icono: "bi-stopwatch", etiqueta: t("ejecMinutosMes"), valor: mes?.minutos ?? 0, decimales: 0, sufijo: " min" },
        { icono: "bi-play-circle", etiqueta: t("ejecucionesMesCorto"), valor: mes ? mes.total : 0, decimales: 0 },
        { icono: "bi-check-circle", etiqueta: t("ejecExitosas"), valor: mes ? mes.exitosas : 0, decimales: 0 }
    ] : [];
    return {
        clave: datos.codigo || datos.nombre,
        datos, principal, rapidos, sinEjecuciones, ultimoMes, mes,
        resto: resultados.filter(r => r !== principal),
        ahorro: principal && principal.valor !== null ? principal.valor : null
    };
}

// Período que cubren las cifras del mes: desde el reinicio del mes (día 1) hasta el último día completo
function textoPeriodoMes() {
    const e = estado.ejecucionesMes;
    if (!e || !e.mes) return "";
    const { anio, mes } = mesDeClave(e.mes);
    const fecha = dia => new Date(anio, mes - 1, dia).toLocaleDateString(locale(), { day: "numeric", month: "long", year: "numeric" });
    if (e.mes !== e.mes_actual) return t("periodoMesCerrado", { inicio: fecha(1), fin: fecha(e.dias_mes) });
    const hoy = (e.dias_transcurridos || 0) + 1;
    if (hoy <= 1) return t("periodoPrimerDia", { inicio: fecha(1) });
    return t("periodoMesCurso", { inicio: fecha(1), fin: fecha(hoy - 1), hoy: hoy, dias: e.dias_mes });
}

// Detalle del mes de una iniciativa (actividad por día y últimas ejecuciones): se pide una vez por lectura de PRISMA
const detallesIniciativaMes = new Map();
function detalleIniciativaMes(codigo) {
    const e = estado.ejecucionesMes;
    const clave = [codigo, e.mes, e.ultima_lectura].join("|");
    if (!detallesIniciativaMes.has(clave)) {
        const params = new URLSearchParams({ iniciativa: codigo, mes: e.mes });
        detallesIniciativaMes.set(clave, fetch(API_INICIO + "/dashboard/ejecuciones?" + params, { headers: { Authorization: "Bearer " + tokenInicio } })
            .then(r => {
                if (r.status === 401) { cerrarSesionVencida(); throw new Error("401"); }
                if (!r.ok) throw new Error("HTTP " + r.status);
                return r.json();
            })
            .catch(error => { detallesIniciativaMes.delete(clave); throw error; }));
    }
    return detallesIniciativaMes.get(clave);
}

// Resultado del mes, actividad diaria y últimas ejecuciones de la iniciativa elegida
function bloqueActividadIniciativa(item, iniciativas) {
    const e = estado.ejecucionesMes;
    const codigo = item.datos.codigo ? item.datos.codigo.toUpperCase() : null;
    if (!e || !codigo) return null;
    const mes = item.mes;
    const bloque = crear("div", "iniciativa-actividad");

    // Resultado del mes: tasa de éxito, parte del ahorro del mes, puesto y última ejecución
    const filas = e.por_iniciativa || [];
    const totalAhorro = filas.reduce((suma, f) => suma + (f.ahorro || 0), 0);
    const ordenadas = filas.filter(f => f.ahorro !== null).sort((a, b) => b.ahorro - a.ahorro);
    const puesto = mes ? ordenadas.findIndex(f => f.codigo === codigo) + 1 : 0;
    const datos = [
        [t("tasaExitoMes"), mes && mes.total ? formatoNumero(mes.exitosas / mes.total * 100, 0) + " %" : "—"],
        [t("participacionMes"), mes && mes.ahorro !== null && totalAhorro > 0 ? formatoNumero(mes.ahorro / totalAhorro * 100, 1) + " %" : "—"],
        [t("puestoMes"), puesto ? t("puestoValor", { n: puesto, total: ordenadas.length }) : "—"],
        [t("ultimaEjecucion"), mes?.ultima_ejecucion ? new Date(mes.ultima_ejecucion).toLocaleString(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : "—"]
    ];
    const resultado = crear("div", "iniciativa-resultado");
    datos.forEach(([etiqueta, valor]) => {
        const dato = crear("div", "iniciativa-resultado-dato");
        dato.append(crear("span", "", etiqueta), crear("strong", "", valor));
        resultado.append(dato);
    });

    // Actividad diaria: una barra por día (exitosas abajo, fallidas u otras arriba)
    const dias = crear("section", "iniciativa-dias");
    const grafica = crear("div", "iniciativa-grafica");
    const leyenda = crear("div", "iniciativa-leyenda");
    leyenda.append(crear("span", "leyenda-exitosas", t("leyendaExitosas")), crear("span", "leyenda-otras", t("leyendaOtras")));
    dias.append(crear("h3", "", t("actividadDiaria") + " · " + nombreMes(e.mes)), resultado, grafica, leyenda);

    // Últimas ejecuciones
    const ultimas = crear("section", "iniciativa-ultimas");
    const cabeza = crear("div", "iniciativa-ultimas-cabeza");
    const verTodas = crear("a", "", t("verTodasEjecuciones"));
    verTodas.href = "#ejecuciones";
    verTodas.addEventListener("click", () => { ejecuciones.iniciativaPendiente = codigo; ejecuciones.pagina = 1; });
    cabeza.append(crear("h3", "", t("ultimasEjecuciones")), verTodas);
    const lista = crear("ol", "iniciativa-ultimas-lista");
    lista.append(crear("li", "vacio", t("estadoCargando")));
    ultimas.append(cabeza, lista);
    bloque.append(dias, ultimas);

    const pintarGrafica = porDia => {
        const { anio, mes: numeroMes } = mesDeClave(e.mes);
        const hoy = e.mes === e.mes_actual ? (e.dias_transcurridos || 0) + 1 : e.dias_mes;
        const valores = new Map((porDia || []).map(d => [Number(d.dia.slice(8, 10)), d]));
        const maximo = Math.max(1, ...[...valores.values()].map(d => d.total));
        const columnas = [];
        for (let dia = 1; dia <= e.dias_mes; dia++) {
            const d = valores.get(dia) || { total: 0, exitosas: 0 };
            const columna = crear("div", "iniciativa-dia" + (dia > hoy ? " futuro" : "") + (dia === hoy && e.mes === e.mes_actual ? " hoy" : ""));
            const barra = crear("div", "iniciativa-dia-barra");
            barra.style.setProperty("--alto", (d.total / maximo * 100).toFixed(1) + "%");
            barra.style.setProperty("--exito", (d.total ? d.exitosas / d.total * 100 : 0).toFixed(1) + "%");
            const fecha = new Date(anio, numeroMes - 1, dia).toLocaleDateString(locale(), { day: "numeric", month: "short" });
            columna.title = t("diaActividad", { dia: fecha, total: formatoNumero(d.total, 0), exitosas: formatoNumero(d.exitosas, 0) });
            columna.append(barra, crear("span", "iniciativa-dia-numero", dia === 1 || dia % (e.dias_mes > 20 && window.innerWidth < 576 ? 10 : 5) === 0 ? String(dia) : ""));
            columnas.push(columna);
        }
        grafica.replaceChildren(...columnas);
        grafica.setAttribute("role", "img");
        grafica.setAttribute("aria-label", t("actividadDiaria"));
    };

    if (item.sinEjecuciones || !mes) {
        pintarGrafica([]);
        lista.replaceChildren(crear("li", "vacio", t("sinEjecucionesAun")));
        return bloque;
    }
    detalleIniciativaMes(codigo).then(datosMes => {
        if (!bloque.isConnected) return;
        if (datosMes.por_dia?.length) pintarGrafica(datosMes.por_dia);
        else if (e.mes === e.mes_actual) pintarGrafica([]); // mes en curso sin ejecuciones: días vacíos, no "cerrado"
        else grafica.replaceChildren(crear("p", "vacio", t("sinDetalleDias")));
        const filasUltimas = (datosMes.ejecuciones || []).slice(0, 12);
        if (!filasUltimas.length) { lista.replaceChildren(crear("li", "vacio", t(e.mes === e.mes_actual ? "sinEjecucionesAun" : "sinDetalleDias"))); return; }
        lista.replaceChildren(...filasUltimas.map(f => {
            const fila = crear("li", "iniciativa-ultima");
            fila.append(crear("span", "iniciativa-ultima-fecha", formatoFechaHora(f.fecha_ejecucion)), chipEstatus(f.estatus),
                crear("span", "iniciativa-ultima-cantidad", formatoNumero(f.cantidad || 0, 0)),
                crear("strong", "iniciativa-ultima-ahorro", f.ahorro === null ? "—" : formatoAhorroEjecucion(f.ahorro)));
            return fila;
        }));
    }).catch(error => {
        console.warn("No se pudo cargar la actividad de la iniciativa:", error);
        if (bloque.isConnected) lista.replaceChildren(crear("li", "vacio", t("noDisponible")));
    });
    return bloque;
}

function bloquePeriodoMes() {
    const texto = textoPeriodoMes();
    const p = crear("p", "iniciativa-periodo");
    if (!texto) return p;
    const i = document.createElement("i");
    i.className = "bi bi-calendar-check";
    i.setAttribute("aria-hidden", "true");
    p.append(i, crear("span", "", texto));
    return p;
}

function pintarResultadosPorProyecto(metricas, idContenedor) {
    vistaIniciativas.metricas = metricas;
    vistaIniciativas.idContenedor = idContenedor;
    const contenedor = document.getElementById(idContenedor);
    if (!metricas.length) {
        contenedor.replaceChildren(crear("p", "vacio", t("sinPorProyecto")));
        return;
    }
    const iniciativas = agruparMetricasPorProyecto(metricas).map(resumenIniciativa);
    const maximo = Math.max(1, ...iniciativas.map(i => i.ahorro || 0));

    // Barra de herramientas: buscar, país y orden
    const barra = crear("div", "panel iniciativas-barra");
    const buscar = crear("label", "iniciativas-buscar");
    const lupa = document.createElement("i");
    lupa.className = "bi bi-search";
    lupa.setAttribute("aria-hidden", "true");
    const entrada = document.createElement("input");
    entrada.type = "search";
    entrada.className = "form-control form-control-sm";
    entrada.placeholder = t("buscarIniciativa");
    entrada.setAttribute("aria-label", t("buscarIniciativa"));
    entrada.value = vistaIniciativas.texto;
    buscar.append(lupa, entrada);

    const paises = [...new Set(iniciativas.map(i => i.datos.pais).filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));
    const filtroPais = crear("div", "iniciativas-paises");
    filtroPais.setAttribute("role", "group");
    filtroPais.setAttribute("aria-label", t("filtrarPais"));
    [["", t("todosPaises")], ...paises.map(p => [p, p])].forEach(([valor, texto]) => {
        const chip = crear("button", "iniciativas-chip", texto);
        chip.type = "button";
        chip.setAttribute("aria-pressed", String(vistaIniciativas.pais === valor));
        chip.addEventListener("click", () => { vistaIniciativas.pais = valor; pintarResultadosPorProyecto(vistaIniciativas.metricas, idContenedor); });
        filtroPais.append(chip);
    });

    const orden = document.createElement("select");
    orden.className = "form-select form-select-sm iniciativas-orden";
    orden.setAttribute("aria-label", t("ordenar"));
    [["ahorro", t("ordenAhorro")], ["nombre", t("ordenNombre")]].forEach(([valor, texto]) => {
        const opcion = crear("option", "", texto);
        opcion.value = valor;
        orden.append(opcion);
    });
    orden.value = vistaIniciativas.orden;
    barra.append(buscar, filtroPais, orden);

    // Lista y detalle
    const cuerpo = crear("div", "iniciativas-cuerpo");
    const lista = crear("div", "panel iniciativas-lista");
    lista.setAttribute("role", "listbox");
    lista.setAttribute("aria-label", t("navIniciativa"));
    const cuenta = crear("div", "iniciativas-cuenta");
    const items = crear("div", "iniciativas-items");
    lista.append(cuenta, items);
    const detalle = crear("section", "panel iniciativa-detalle");
    detalle.setAttribute("aria-live", "polite");
    cuerpo.append(lista, detalle);
    requestAnimationFrame(ajustarAltoIniciativas);

    const pintarDetalle = item => {
        if (!item) {
            detalle.replaceChildren(crear("p", "vacio", t("sinCoincidencias")));
            return;
        }
        const cabecera = crear("header", "iniciativa-cabecera");
        const textos = crear("div");
        const etiquetas = crear("div", "proyecto-etiquetas");
        if (item.datos.codigo) etiquetas.append(crear("span", "proyecto-codigo", item.datos.codigo));
        etiquetas.append(crear("span", "proyecto-pais", item.datos.pais || t("paisNoDisponible")));
        textos.append(crear("h2", "", item.datos.nombre), etiquetas);
        const ver = crear("a", "iniciativa-ver-ejecuciones", "");
        ver.href = "#ejecuciones";
        const icono = document.createElement("i");
        icono.className = "bi bi-play-circle";
        icono.setAttribute("aria-hidden", "true");
        ver.append(icono, crear("span", "", t("verEjecuciones")));
        ver.addEventListener("click", () => { ejecuciones.iniciativaPendiente = item.datos.codigo || ""; ejecuciones.pagina = 1; });
        const acciones = crear("div", "iniciativa-acciones");
        const ficha = item.datos.codigo ? bloqueFichaIniciativa(item.datos.codigo.toUpperCase()) : null;
        if (ficha) {
            const botonFicha = crear("button", "iniciativa-ver-ejecuciones", "");
            botonFicha.type = "button";
            const iconoFicha = document.createElement("i");
            iconoFicha.className = "bi bi-card-list";
            iconoFicha.setAttribute("aria-hidden", "true");
            botonFicha.append(iconoFicha, crear("span", "", t("verFicha")));
            botonFicha.addEventListener("click", () => mostrarDetalleEjecucion([ficha], item.datos.nombre));
            acciones.append(botonFicha);
        }
        acciones.append(ver);
        cabecera.append(textos, acciones);

        const cifras = crear("div", "iniciativa-cifras");
        if (item.principal) {
            const destacado = crear("div", "proyecto-destacado");
            destacado.append(crear("span", "", item.principal.nombre),
                crear("strong", "", item.principal.valor === null ? t("noDisponible") : formatoCategoria("ahorro", item.principal.valor)));
            cifras.append(destacado);
        }
        if (item.sinEjecuciones) {
            const bloque = crear("div", "iniciativa-mes");
            bloque.append(crear("h3", "", t("ejecucionesDelMes", { mes: nombreMes(estado.ejecucionesMes.mes) })), bloquePeriodoMes(),
                crear("p", "iniciativa-sin-ejecuciones", item.ultimoMes
                    ? t("sinEjecucionesMes", { mes: nombreMes(estado.ejecucionesMes.mes), ultimo: nombreMes(item.ultimoMes) })
                    : t("sinEjecucionesNunca")));
            cifras.append(bloque);
        }
        if (item.rapidos.length) {
            const bloque = crear("div", "iniciativa-mes");
            bloque.append(crear("h3", "", t("ejecucionesDelMes", { mes: nombreMes(estado.ejecucionesMes.mes) })), bloquePeriodoMes());
            const fila = crear("div", "proyecto-rapidos");
            item.rapidos.forEach(r => {
                const dato = crear("div", "proyecto-rapido" + (r.categoria === "ahorro" ? " proyecto-rapido-ahorro" : ""));
                const i = document.createElement("i");
                i.className = "bi " + r.icono;
                i.setAttribute("aria-hidden", "true");
                const valor = r.valor === null || r.valor === undefined ? "—"
                    : r.categoria === "ahorro" ? formatoMoneda(r.valor)
                    : r.categoria === "horas" ? formatoHorasEjecucion(r.valor)
                    : formatoNumero(r.valor, r.decimales) + (r.sufijo || "");
                dato.append(i, crear("strong", "", valor), crear("span", "", r.etiqueta));
                dato.title = r.etiqueta + ": " + valor;
                fila.append(dato);
            });
            bloque.append(fila);
            cifras.append(bloque);
        }
        const partes = [cabecera, cifras];
        if (item.resto.length) {
            const bloque = crear("div", "iniciativa-resto");
            bloque.append(crear("h3", "", t("otrasMetricas")));
            const listaResto = crear("div", "resumen-resultados-lista");
            item.resto.forEach(r => agregarResultadoProyecto(listaResto, r.nombre, null, r.valor, r.categoria, r.error));
            bloque.append(listaResto);
            partes.push(bloque);
        }
        const actividad = bloqueActividadIniciativa(item, iniciativas);
        if (actividad) partes.push(actividad);
        detalle.replaceChildren(...partes);
    };

    const pintarLista = () => {
        const texto = vistaIniciativas.texto.trim().toLocaleLowerCase();
        const visibles = iniciativas
            .filter(i => !vistaIniciativas.pais || i.datos.pais === vistaIniciativas.pais)
            .filter(i => !texto || (i.datos.nombre + " " + (i.datos.codigo || "")).toLocaleLowerCase().includes(texto))
            .sort(vistaIniciativas.orden === "nombre"
                ? (a, b) => a.datos.nombre.localeCompare(b.datos.nombre, "es")
                : (a, b) => (b.ahorro || 0) - (a.ahorro || 0));
        cuenta.textContent = t("iniciativasCuenta", { n: visibles.length, total: iniciativas.length });
        if (!visibles.some(i => i.clave === vistaIniciativas.seleccion)) vistaIniciativas.seleccion = visibles[0]?.clave ?? null;
        if (!visibles.length) items.replaceChildren(crear("p", "vacio", t("sinCoincidencias")));
        else items.replaceChildren(...visibles.map(item => {
            const boton = crear("button", "iniciativa-item");
            boton.type = "button";
            boton.setAttribute("role", "option");
            const elegida = item.clave === vistaIniciativas.seleccion;
            boton.setAttribute("aria-selected", String(elegida));
            const nombre = crear("span", "iniciativa-item-nombre", item.datos.nombre);
            nombre.title = item.datos.nombre;
            const meta = crear("span", "iniciativa-item-meta", [item.datos.codigo, item.datos.pais].filter(Boolean).join(" · "));
            const valor = crear("strong", "iniciativa-item-valor", item.ahorro === null ? "—" : formatoCompacto("ahorro", convertir(item.ahorro)) + t("porMesCorto"));
            const barraValor = crear("span", "iniciativa-item-barra");
            barraValor.style.setProperty("--ancho", Math.max(2, (item.ahorro || 0) / maximo * 100) + "%");
            boton.append(nombre, valor, meta, barraValor);
            boton.addEventListener("click", () => {
                vistaIniciativas.seleccion = item.clave;
                items.querySelectorAll(".iniciativa-item").forEach(b => b.setAttribute("aria-selected", String(b === boton)));
                pintarDetalle(item);
                if (window.matchMedia("(max-width: 900px)").matches) detalle.scrollIntoView({ behavior: "smooth", block: "start" });
            });
            return boton;
        }));
        pintarDetalle(visibles.find(i => i.clave === vistaIniciativas.seleccion));
    };

    entrada.addEventListener("input", () => { vistaIniciativas.texto = entrada.value; pintarLista(); });
    orden.addEventListener("change", () => { vistaIniciativas.orden = orden.value; pintarLista(); });
    contenedor.replaceChildren(barra, cuerpo);
    pintarLista();
}

function agregarResultadoProyecto(contenedor, nombre, tipo, valor, categoria, error) {
    const fila = crear("div", "resumen-resultado-fila");
    const texto = crear("div", "resumen-resultado-identidad");
    const etiqueta = crear("div", "resumen-resultado-nombre", nombre || t("metricaSinNombre"));
    etiqueta.title = nombre || "";
    texto.append(etiqueta);
    if (tipo) texto.append(crear("div", "resumen-resultado-tipo", tipo));
    const cifra = crear("strong", "text-end", valor === null ? t("noDisponible") : formatoCategoria(categoria, valor));
    fila.append(texto, cifra);
    if (error) fila.append(crear("p", "small text-warning mb-0 mt-1", error));
    contenedor.append(fila);
}

// ---------- Detalle por ejecución ----------
// Lo que PRISMA entregó en GET /api/v1/ejecuciones. El detalle vive el mes en curso; un mes cerrado muestra su resultado guardado.
const ejecuciones = { datos: null, pagina: 1, solicitud: 0 };
const ESTATUS_EJECUCIONES = ["EXITOSA", "FALLIDA", "PARCIAL", "CANCELADA", "TIMEOUT"];

function formatoFechaHora(valor) {
    if (!valor) return "—";
    return new Date(valor).toLocaleString(locale(), { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

function formatoAhorroEjecucion(valor) {
    return valor === null || valor === undefined ? "—" : formatoMoneda(valor, true);
}

// Horas hombre y minutos ahorrados de una ejecución o de un mes
function formatoHorasEjecucion(valor) {
    return valor === null || valor === undefined ? "—" : formatoNumero(valor, valor !== 0 && Math.abs(valor) < 10 ? 2 : 1) + " h";
}
function formatoMinutosEjecucion(valor) {
    return valor === null || valor === undefined ? "—" : formatoNumero(Math.round(valor), 0) + " min";
}
// Ahorro por caso: el ahorro dividido por la cantidad procesada por las exitosas
function ahorroPorCaso(ahorro, casos) {
    return ahorro === null || ahorro === undefined ? null : casos ? ahorro / casos : 0;
}

// PRISMA entrega "CÓDIGO | Nombre | Tipo": el código ya se muestra aparte, así que basta el nombre
function nombreIniciativaCorto(fila) {
    const partes = String(fila.nombre || "").split("|").map(parte => parte.trim()).filter(Boolean);
    if (!partes.length) return fila.codigo;
    return partes.length > 1 && partes[0].toUpperCase() === String(fila.codigo).toUpperCase() ? partes[1] : partes[0];
}

// Resumen del mes en curso por iniciativa: lo usa el Detalle por iniciativa (ejecuciones -> iniciativa)
async function cargarEjecucionesMes() {
    try {
        const respuesta = await fetch(API_INICIO + "/dashboard/ejecuciones", { headers: { Authorization: "Bearer " + tokenInicio } });
        if (respuesta.status === 401) return cerrarSesionVencida();
        if (!respuesta.ok) throw new Error("HTTP " + respuesta.status);
        const datos = await respuesta.json();
        estado.ejecucionesMes = { mes: datos.mes, mes_actual: datos.mes_actual, dias_mes: datos.dias_mes, dias_transcurridos: datos.dias_transcurridos,
            ultima_lectura: datos.ultima_lectura, por_iniciativa: datos.por_iniciativa, ultimo_mes: datos.ultimo_mes_por_iniciativa || {},
            fichas: datos.fichas_iniciativa || {} };
        if (vistaIniciativas.idContenedor) pintarResultadosPorProyecto(vistaIniciativas.metricas, vistaIniciativas.idContenedor);
    } catch (error) {
        console.warn("No se pudieron cargar las ejecuciones del mes:", error);
    }
}

// ---------- Detalle anual (nivel 4): la suma de los meses cerrados de cada año, por grupo ----------
const anual = { datos: null, clave: "", anio: "", solicitud: 0 };
const ICONOS_GRUPO = { ahorro: "bi-cash-coin", horas: "bi-clock-history", ejecuciones: "bi-gear-wide-connected" };

// Los valores ya llegan convertidos con la tasa de cada mes
function formatoAnual(categoria, valor, moneda) {
    if (valor === null || valor === undefined) return "—";
    if (categoria === "ahorro") return (moneda === "USD" ? "US$" : moneda) + " " + formatoNumero(valor, 2);
    return formatoNumero(valor, categoria === "horas" ? 2 : 0) + (categoria === "horas" ? " h" : "");
}

async function cargarAnual() {
    const codigoMoneda = monedaEfectiva();
    const clave = (anual.anio || "actual") + "|" + codigoMoneda;
    if (anual.datos && anual.clave === clave) return pintarAnual();
    const solicitud = ++anual.solicitud;
    try {
        const respuesta = await fetch(API_INICIO + "/dashboard/detalle-anual?moneda=" + encodeURIComponent(codigoMoneda) +
            (anual.anio ? "&anio=" + encodeURIComponent(anual.anio) : ""), { headers: { Authorization: "Bearer " + tokenInicio } });
        if (respuesta.status === 401) return cerrarSesionVencida();
        if (!respuesta.ok) throw new Error("HTTP " + respuesta.status);
        const datos = await respuesta.json();
        if (solicitud !== anual.solicitud) return;
        anual.datos = datos;
        anual.clave = clave;
        pintarAnual();
    } catch (error) {
        console.warn("No se pudo cargar el detalle anual:", error);
        if (solicitud === anual.solicitud) document.getElementById("anualEstado").textContent = t("anualError");
    }
}

const SVG_NS = "http://www.w3.org/2000/svg";
function elementoSvg(etiqueta, atributos = {}, texto = null) {
    const el = document.createElementNS(SVG_NS, etiqueta);
    Object.entries(atributos).forEach(([clave, valor]) => el.setAttribute(clave, String(valor)));
    if (texto !== null) el.textContent = texto;
    return el;
}

function mesCorto(clave) {
    const { anio, mes } = mesDeClave(clave);
    const texto = new Date(anio, mes - 1, 1).toLocaleDateString(locale(), { month: "short" }).replace(".", "");
    return texto.charAt(0).toLocaleUpperCase(locale()) + texto.slice(1);
}

// Lo generado cada mes por los grupos de una categoría (ahorro u horas), solo meses cerrados: null si ese mes no tiene dato
function serieAnual(d, categoria) {
    const ids = d.grupos.filter(g => g.categoria === categoria).map(g => g.id);
    return d.meses.map(m => {
        const valores = ids.map(id => m.valores[id]).filter(v => v !== undefined && v !== null);
        return { mes: m.mes, cerrado: m.estado === "cerrado", valor: m.estado === "cerrado" && valores.length ? valores.reduce((a, b) => a + b, 0) : null };
    });
}

// Marco común de las dos gráficas: rejilla horizontal con su escala y los meses abajo
function marcoGrafico(maximo, categoria, etiquetas) {
    const ancho = 640, alto = 280, izq = 62, der = 14, arriba = 16, abajo = 30;
    const svg = elementoSvg("svg", { viewBox: "0 0 " + ancho + " " + alto, class: "anual-svg", role: "img", preserveAspectRatio: "xMidYMid meet" });
    const area = { izq, der: ancho - der, arriba, abajo: alto - abajo };
    for (let paso = 0; paso <= 4; paso++) {
        const y = area.abajo - (area.abajo - area.arriba) * paso / 4;
        svg.append(elementoSvg("line", { x1: izq, x2: area.der, y1: y, y2: y, class: "ag-rejilla" }),
            elementoSvg("text", { x: izq - 8, y: y + 4, class: "ag-eje", "text-anchor": "end" }, formatoCompacto(categoria, maximo * paso / 4)));
    }
    const ancho_col = (area.der - area.izq) / etiquetas.length;
    etiquetas.forEach((texto, i) => svg.append(elementoSvg("text", { x: area.izq + ancho_col * (i + .5), y: alto - 10, class: "ag-eje", "text-anchor": "middle" }, texto)));
    return { svg, area, ancho_col, y: valor => area.abajo - (area.abajo - area.arriba) * (maximo ? valor / maximo : 0) };
}

function sinGrafico(contenedor) {
    contenedor.replaceChildren(crear("p", "vacio", t("anualSinGrafico")));
}

// Gráfico de crecimiento: el ahorro acumulado del año, mes cerrado a mes cerrado
function graficoCrecimiento(d, contenedor) {
    const serie = serieAnual(d, "ahorro");
    if (!serie.some(p => p.valor !== null)) return sinGrafico(contenedor);
    let suma = 0;
    const puntos = serie.map(p => p.valor === null ? null : (suma += p.valor));
    const maximo = Math.max(...puntos.filter(v => v !== null), 1);
    const g = marcoGrafico(maximo, "ahorro", d.meses.map(m => mesCorto(m.mes)));
    g.svg.setAttribute("aria-label", t("anualCrecimientoTitulo"));
    const xs = i => g.area.izq + g.ancho_col * (i + .5);
    const trazados = puntos.map((v, i) => v === null ? null : [xs(i), g.y(v)]).filter(Boolean);
    const linea = trazados.map(([x, y], i) => (i ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1)).join(" ");
    const [ultimoX, ultimoY] = trazados[trazados.length - 1];
    g.svg.append(
        elementoSvg("path", { d: linea + " L" + ultimoX.toFixed(1) + " " + g.area.abajo + " L" + trazados[0][0].toFixed(1) + " " + g.area.abajo + " Z", class: "ag-area" }),
        elementoSvg("path", { d: linea, class: "ag-linea" }));
    puntos.forEach((v, i) => {
        if (v === null) return;
        const punto = elementoSvg("circle", { cx: xs(i), cy: g.y(v), r: 4, class: "ag-punto" });
        punto.append(elementoSvg("title", {}, nombreMes(serie[i].mes) + ": " + formatoCompacto("ahorro", serie[i].valor) + " · " + t("anualAcumulado") + " " + formatoCompacto("ahorro", v)));
        g.svg.append(punto);
    });
    g.svg.append(elementoSvg("text", { x: Math.min(ultimoX, g.area.der - 4), y: Math.max(ultimoY - 14, 12), class: "ag-valor", "text-anchor": "end" }, formatoCompacto("ahorro", suma)));
    contenedor.replaceChildren(g.svg);
}

// Gráfico de cascada: cada mes cerrado suma sus horas hombre sobre lo que ya llevaba el año; al final, el total.
function graficoCascada(d, contenedor) {
    const serie = serieAnual(d, "horas");
    if (!serie.some(p => p.valor !== null)) return sinGrafico(contenedor);
    const total = serie.reduce((a, p) => a + (p.valor || 0), 0);
    const g = marcoGrafico(Math.max(total, 1), "horas", [...d.meses.map(m => mesCorto(m.mes)), t("anualTotal")]);
    g.svg.setAttribute("aria-label", t("anualCascadaTitulo"));
    const ancho = g.ancho_col * .56;
    const xc = i => g.area.izq + g.ancho_col * (i + .5);
    let base = 0, previo = null;
    serie.forEach((p, i) => {
        if (p.valor === null) return;
        const arriba = g.y(base + p.valor), abajo = g.y(base);
        if (previo !== null) g.svg.append(elementoSvg("line", { x1: xc(previo.i) + ancho / 2, x2: xc(i) - ancho / 2, y1: g.y(base), y2: g.y(base), class: "ag-conector" }));
        const barra = elementoSvg("rect", { x: xc(i) - ancho / 2, y: arriba, width: ancho, height: Math.max(abajo - arriba, 1.5), rx: 2, class: "ag-barra" });
        barra.append(elementoSvg("title", {}, nombreMes(p.mes) + ": +" + formatoCompacto("horas", p.valor)));
        g.svg.append(barra);
        base += p.valor;
        previo = { i };
    });
    const k = serie.length;
    if (previo !== null) g.svg.append(elementoSvg("line", { x1: xc(previo.i) + ancho / 2, x2: xc(k) - ancho / 2, y1: g.y(total), y2: g.y(total), class: "ag-conector" }));
    const barraTotal = elementoSvg("rect", { x: xc(k) - ancho / 2, y: g.y(total), width: ancho, height: g.area.abajo - g.y(total), rx: 2, class: "ag-barra ag-barra-total" });
    barraTotal.append(elementoSvg("title", {}, t("anualTotal") + ": " + formatoCompacto("horas", total)));
    g.svg.append(barraTotal, elementoSvg("text", { x: xc(k), y: Math.max(g.y(total) - 6, 12), class: "ag-valor", "text-anchor": "middle" }, formatoCompacto("horas", total)));
    contenedor.replaceChildren(g.svg);
}

function pintarAnual() {
    if (!anual.datos) return;
    // Las ejecuciones no se muestran en el detalle anual
    const d = { ...anual.datos, grupos: anual.datos.grupos.filter(g => g.categoria !== "ejecuciones") };
    const anios = document.getElementById("anualAnios");
    anios.replaceChildren(...d.anios_disponibles.map(a => {
        const chip = crear("button", "iniciativas-chip", String(a));
        chip.type = "button";
        chip.setAttribute("aria-pressed", String(a === d.anio));
        chip.addEventListener("click", () => { anual.anio = String(a); cargarAnual(); });
        return chip;
    }));
    const cerrados = d.meses.filter(m => m.estado === "cerrado").length;
    document.getElementById("anualEstado").textContent = t("anualEstado", { anio: d.anio, n: cerrados });

    graficoCrecimiento(d, document.getElementById("anualCrecimiento"));
    graficoCascada(d, document.getElementById("anualCascada"));

    const contenedor = document.getElementById("anualGrupos");
    const totales = document.getElementById("anualTotales");
    if (!d.grupos.length) {
        contenedor.replaceChildren(crear("p", "vacio panel", t("anualVacio")));
        totales.replaceChildren();
        return;
    }
    // Lista de totales: el nombre de cada grupo y lo que suma en el año
    totales.replaceChildren(...d.grupos.map(g => {
        const fila = crear("li", "anual-total-fila");
        const icono = document.createElement("i");
        icono.className = "bi " + (ICONOS_GRUPO[g.categoria] || "bi-collection");
        icono.setAttribute("aria-hidden", "true");
        const nombre = crear("span", "anual-total-nombre", g.nombre);
        nombre.title = g.nombre;
        const valor = crear("strong", "", g.meses_cerrados === 0 ? "—" : formatoAnual(g.categoria, g.total, d.moneda));
        if (g.meses_cerrados === 0) valor.title = t("anualSinMeses");
        fila.append(icono, nombre, valor);
        if (g.meses_cerrados === 0) fila.append(crear("small", "", t("anualSinMeses")));
        return fila;
    }));
    contenedor.replaceChildren(...d.grupos.map(g => {
        const tarjeta = crear("article", "panel anual-grupo");
        const icono = document.createElement("i");
        icono.className = "bi " + (ICONOS_GRUPO[g.categoria] || "bi-collection");
        icono.setAttribute("aria-hidden", "true");
        const textos = crear("div");
        // Sin ningún mes con dato, un 0 sería engañoso: se dice por qué no hay total
        if (g.meses_cerrados === 0) {
            textos.append(crear("span", "anual-grupo-nombre", g.nombre), crear("strong", "", "—"), crear("small", "", t("anualSinMeses")));
        } else {
            const meses = d.meses.filter(m => m.estado === "cerrado" && m.valores[g.id] !== undefined && m.valores[g.id] !== null);
            const mejor = meses.reduce((a, b) => b.valores[g.id] > a.valores[g.id] ? b : a);
            textos.append(crear("span", "anual-grupo-nombre", g.nombre), crear("strong", "", formatoAnual(g.categoria, g.total, d.moneda)));
            const detalle = crear("dl", "anual-grupo-datos");
            [[t("anualPromedio"), formatoAnual(g.categoria, g.total / g.meses_cerrados, d.moneda)],
             [t("anualMejorMes"), nombreMes(mejor.mes, false) + " · " + formatoAnual(g.categoria, mejor.valores[g.id], d.moneda)],
             [t("anualMesesCerradosEtiqueta"), String(g.meses_cerrados)]].forEach(([clave, valor]) => {
                const fila = crear("div");
                fila.append(crear("dt", "", clave), crear("dd", "", valor));
                detalle.append(fila);
            });
            textos.append(detalle);
        }
        tarjeta.append(icono, textos);
        return tarjeta;
    }));
}

async function cargarEjecuciones() {
    const solicitud = ++ejecuciones.solicitud;
    const params = new URLSearchParams({ pagina: String(ejecuciones.pagina) });
    const mes = document.getElementById("ejecMes").value;
    const iniciativa = ejecuciones.iniciativaPendiente ?? document.getElementById("ejecIniciativa").value;
    const estatus = document.getElementById("ejecEstatus").value;
    if (mes) params.set("mes", mes);
    if (iniciativa) params.set("iniciativa", iniciativa);
    if (estatus) params.set("estatus", estatus);
    document.getElementById("ejecEstado").textContent = t("estadoCargando");
    try {
        const respuesta = await fetch(API_INICIO + "/dashboard/ejecuciones?" + params, {
            headers: { Authorization: "Bearer " + tokenInicio }
        });
        if (respuesta.status === 401) return cerrarSesionVencida();
        if (!respuesta.ok) throw new Error("HTTP " + respuesta.status);
        const datos = await respuesta.json();
        if (solicitud !== ejecuciones.solicitud) return;
        ejecuciones.datos = datos;
        if (ejecuciones.iniciativaPendiente !== undefined) {
            document.getElementById("ejecIniciativa").dataset.pendiente = ejecuciones.iniciativaPendiente;
            delete ejecuciones.iniciativaPendiente;
        }
        pintarEjecuciones();
    } catch (error) {
        if (solicitud !== ejecuciones.solicitud) return;
        console.error("No se pudo cargar el detalle de ejecuciones:", error);
        document.getElementById("ejecEstado").textContent = t("ejecError");
    }
}

function pintarFiltrosEjecuciones(datos) {
    const llenar = (id, opciones, valor) => {
        const select = document.getElementById(id);
        select.replaceChildren(...opciones.map(([v, texto]) => {
            const opcion = crear("option", "", texto);
            opcion.value = v;
            return opcion;
        }));
        select.value = opciones.some(([v]) => v === valor) ? valor : opciones[0][0];
    };
    llenar("ejecMes", datos.meses.map(m => [m, m === datos.mes_actual ? t("ejecMesActual", { mes: nombreMes(m) }) : nombreMes(m)]), datos.mes);
    llenar("ejecIniciativa", [["", t("ejecTodas")], ...datos.iniciativas.map(i => [i.codigo, i.codigo + " · " + nombreIniciativaCorto(i)])],
        document.getElementById("ejecIniciativa").dataset.pendiente ?? document.getElementById("ejecIniciativa").value);
    delete document.getElementById("ejecIniciativa").dataset.pendiente;
    llenar("ejecEstatus", [["", t("ejecTodos")], ...ESTATUS_EJECUCIONES.map(e => [e, t("est_" + e)])],
        document.getElementById("ejecEstatus").value);
}

// En pantallas angostas cada fila de la tabla se ve como una tarjeta: cada celda lleva el nombre de su columna
function etiquetarCeldas(cuerpo) {
    const titulos = [...cuerpo.closest("table").querySelectorAll("thead th")].map(th => th.textContent.trim());
    cuerpo.querySelectorAll("tr").forEach(fila => [...fila.children].forEach((celda, i) => {
        if (titulos[i]) celda.dataset.etiqueta = titulos[i];
    }));
}

function chipEstatus(estatus) {
    return crear("span", "ejec-estatus ejec-" + String(estatus || "").toLowerCase(), t("est_" + estatus) || estatus || "—");
}

// Tiempo legible: minutos hasta una hora y horas desde ahí (como en la planilla: "20 M", "2 H")
function formatoTiempoPlanilla(minutos) {
    if (minutos === null || minutos === undefined || !Number.isFinite(Number(minutos))) return "—";
    const m = Number(minutos);
    if (m < 1 && m > 0) return formatoNumero(m * 60, 0) + " s";
    if (m < 60) return formatoNumero(m, m % 1 ? 1 : 0) + " min";
    const h = m / 60;
    return formatoNumero(h, h % 1 ? 1 : 0) + " h";
}

// Cálculo de una ejecución con el formato de la planilla: 1 caso a mano | esta ejecución | resultado
function tablaCalculoEjecucion(fila) {
    const p = fila.planilla || {};
    const tabla = crear("table", "ejec-calculo");
    const cabeza = crear("thead");
    const filaCabeza = crear("tr");
    ["", t("plManual"), t("plEjecucion"), t("plResultado")].forEach(texto => filaCabeza.append(crear("th", "", texto)));
    cabeza.append(filaCabeza);
    const cuerpo = crear("tbody");
    const agregar = (titulo, manual, ejecucion, resultado, clase = "") => {
        const tr = crear("tr", clase);
        const th = crear("th", "", titulo);
        th.scope = "row";
        tr.append(th, crear("td", "num", manual), crear("td", "num", ejecucion), crear("td", "num ejec-calculo-resultado", resultado));
        cuerpo.append(tr);
    };
    agregar(t("plCantidad"), "1", p.casos === null || p.casos === undefined ? "—" : formatoNumero(p.casos, p.casos % 1 ? 2 : 0), "");
    agregar(t("plTiempo"), formatoTiempoPlanilla(p.minutos_caso_a_mano), formatoTiempoPlanilla(p.minutos_ejecucion), formatoTiempoPlanilla(p.minutos_ahorrados));
    agregar(t("plCosto"), formatoAhorroEjecucion(p.costo_caso_a_mano), formatoAhorroEjecucion(p.minutos_ejecucion === undefined ? null : 0),
        formatoAhorroEjecucion(p.ahorro), "ejec-calculo-total");
    tabla.append(cabeza, cuerpo);
    const bloque = crear("section", "ejec-calculo-bloque");
    bloque.append(crear("h6", "", t("plTitulo")), tabla);
    if (fila.estatus !== "EXITOSA") bloque.append(crear("p", "nota mb-0", t("plNoExitosa")));
    bloque.append(crear("p", "nota mb-0", p.ahorro === null || p.ahorro === undefined
        ? t("plSinDatos") : t("plNota", { costo: formatoAhorroEjecucion(p.costo_hora) })));
    return bloque;
}

// Las métricas activas de la iniciativa con su resultado, aparte del cálculo de tiempos y costos de la ejecución
function bloqueMetricasIniciativa(codigo) {
    const metricas = (ejecuciones.datos?.metricas_por_iniciativa || []).filter(m => m.codigo === codigo);
    const bloque = crear("section", "ejec-calculo-bloque");
    bloque.append(crear("h6", "", t("ejecMetricasTitulo")));
    if (!metricas.length) {
        bloque.append(crear("p", "nota mb-0", t("ejecMetricasVacio")));
        return bloque;
    }
    const tabla = crear("table", "ejec-calculo ejec-metricas-tabla");
    const cabeza = crear("thead");
    const filaCabeza = crear("tr");
    [t("colMetrica"), t("colNivel"), t("colGrupo"), t("colResultado")].forEach((texto, i) => filaCabeza.append(crear("th", i === 3 ? "num" : "", texto)));
    cabeza.append(filaCabeza);
    const cuerpo = crear("tbody");
    metricas.forEach(m => {
        const tr = crear("tr");
        const nombre = crear("th", "", m.metrica);
        nombre.scope = "row";
        if (m.descripcion) nombre.append(crear("small", "ejec-metrica-desc", m.descripcion));
        const valor = m.valor === null ? "—" : m.categoria === "ahorro" ? formatoAhorroEjecucion(m.valor) : formatoNumero(m.valor, m.valor % 1 ? 2 : 0);
        const resultado = crear("td", "num ejec-calculo-resultado", valor);
        resultado.title = m.error || "";
        tr.append(nombre, crear("td", "", t(m.capa === 3 ? "ejecMetricaGlobal" : "ejecMetricaIniciativa")), crear("td", "", m.grupo || "—"), resultado);
        cuerpo.append(tr);
    });
    tabla.append(cabeza, cuerpo);
    bloque.append(tabla, crear("p", "nota mb-0", t("ejecMetricasNota")));
    return bloque;
}

// ---- Bloques del detalle: cada uno es un título y una lista de datos ----
function bloqueDatos(titulo, pares, nota) {
    const bloque = crear("section", "ejec-calculo-bloque");
    bloque.append(crear("h6", "", titulo));
    const lista = crear("dl", "ejec-detalle");
    pares.forEach(([clave, valor]) => {
        lista.append(crear("dt", "", clave));
        const dd = crear("dd", "");
        if (valor !== null && typeof valor === "object") dd.append(crear("pre", "", JSON.stringify(valor, null, 2)));
        else dd.textContent = valor === null || valor === undefined || valor === "" ? "—" : String(valor);
        lista.append(dd);
    });
    bloque.append(lista);
    if (nota) bloque.append(crear("p", "nota mb-0", nota));
    return bloque;
}

const numeroODash = (v, dec = 0) => v === null || v === undefined || !Number.isFinite(Number(v)) ? null : formatoNumero(Number(v), Number(v) % 1 ? Math.max(dec, 2) : dec);

// Lo que PRISMA informa de la iniciativa (su ficha) y los parámetros con los que se calcula
function bloqueFichaIniciativa(codigo) {
    const f = estado.ejecucionesMes?.fichas?.[codigo];
    if (!f) return null;
    const min = v => v === null || v === undefined ? null : formatoTiempoPlanilla(v);
    return bloqueDatos(t("ejecSecFicha"), [
        [t("fiPais"), f.pais], [t("fiEstado"), f.estado], [t("fiTipo"), f.tipo && f.tipo.replace(/_/g, " ")], [t("fiTorre"), f.torre],
        [t("fiTecnologias"), f.tecnologias.length ? f.tecnologias.join(", ") : null], [t("fiImplementada"), f.implementada],
        [t("fiMetodologia"), f.metodologia], [t("fiUnidad"), f.unidad_volumen],
        [t("fiTiempoMin"), min(f.tiempo_manual_min)], [t("fiTiempoMax"), min(f.tiempo_manual_max)], [t("fiTiempoProm"), min(f.tiempo_manual_promedio)],
        [t("fiVolumen"), numeroODash(f.volumen_mensual)], [t("fiPorcAut"), f.porcentaje_automatizacion === null ? null : numeroODash(f.porcentaje_automatizacion, 0) + " %"],
        [t("fiHH"), f.hh_estimadas === null ? null : numeroODash(f.hh_estimadas, 1) + " h/mes" + (f.hh_origen ? " · " + f.hh_origen.replace(/_/g, " ") : "")],
        [t("fiCobertura"), f.universo === null ? null : numeroODash(f.automatizados) + " / " + numeroODash(f.universo) + (f.cobertura_pct === null ? "" : " (" + numeroODash(f.cobertura_pct, 1) + " %)")],
        [t("fiMulta"), f.tiene_multa === null ? null : t(f.tiene_multa ? "valSi" : "valNo")]
    ].filter(([, v]) => v !== null && v !== undefined && v !== ""));
}

function mostrarDetalleEjecucion(bloques, titulo = t("ejecDetalleTitulo")) {
    document.getElementById("tituloDetalleEjecucion").textContent = titulo;
    document.getElementById("cuerpoDetalleEjecucion").replaceChildren(...bloques.filter(Boolean));
    bootstrap.Modal.getOrCreateInstance(document.getElementById("modalDetalleEjecucion")).show();
}

// Detalle de una fila «Métrica»: la iniciativa y sus métricas con su resultado
function abrirDetalleMetrica(metrica) {
    mostrarDetalleEjecucion([
        bloqueDatos(t("colIniciativa"), [[t("colIniciativa"), metrica.codigo + " · " + nombreIniciativaCorto({ codigo: metrica.codigo, nombre: metrica.nombre_iniciativa })]]),
        bloqueMetricasIniciativa(metrica.codigo)]);
}

// Detalle de una ejecución: sus datos, el cálculo de tiempos y costos, las métricas con su resultado y lo que envió PRISMA.
// El resultado del mes y la ficha de la iniciativa viven en el Detalle por iniciativa
// (la ficha se abre con el botón de su cabecera).
function abrirDetalleEjecucion(fila) {
    const detalle = fila.detalle;
    const deLaEjecucion = [
        [t("colIniciativa"), fila.codigo + " · " + nombreIniciativaCorto(fila)],
        [t("colFecha"), formatoFechaHora(fila.fecha_ejecucion)],
        [t("ejecFechaRecepcion"), fila.fecha_recepcion ? formatoFechaHora(fila.fecha_recepcion) : null],
        [t("colEstatus"), t("est_" + fila.estatus)],
        [t("colCantidad"), fila.cantidad === null || fila.cantidad === undefined ? null : formatoNumero(fila.cantidad, 0)],
        [t("fiDuracion"), fila.tiempo_ejecucion === null || fila.tiempo_ejecucion === undefined ? null : formatoTiempoPlanilla(fila.tiempo_ejecucion / 60)]
    ];
    let deprisma = null;
    if (detalle && typeof detalle === "object" && !Array.isArray(detalle)) {
        if (Object.keys(detalle).length) deprisma = bloqueDatos(t("ejecSecPrisma"), Object.entries(detalle));
    } else if (detalle !== null && detalle !== undefined) {
        deprisma = bloqueDatos(t("ejecSecPrisma"), [[t("colDetalle"), detalle]]);
    }
    mostrarDetalleEjecucion([
        bloqueDatos(t("ejecSecEjecucion"), deLaEjecucion),
        tablaCalculoEjecucion(fila),
        bloqueMetricasIniciativa(fila.codigo),
        deprisma]);
}

function pintarEjecuciones() {
    const datos = ejecuciones.datos;
    if (!datos) return;
    pintarFiltrosEjecuciones(datos);
    const filtrado = Boolean(document.getElementById("ejecIniciativa").value || document.getElementById("ejecEstatus").value);

    // Estado: mes cerrado o última lectura
    const estadoTexto = datos.cerrado && !datos.ejecuciones.length
        ? t("ejecMesCerrado", { fecha: formatoFechaHora(datos.cerrado_en) })
        : datos.ultima_lectura ? t("ejecUltimaLectura", { fecha: formatoFechaHora(datos.ultima_lectura) }) : t("ejecSinLectura");
    document.getElementById("ejecEstado").textContent = estadoTexto;

    // Indicadores del mes
    const tot = datos.totales;
    const otras = tot.parciales + tot.canceladas + tot.timeout;
    // Primera fila: los valores que generaron; segunda fila: cuántas ejecuciones y casos
    const indicadores = [
        // El tiempo (horas hombre y minutos) no va aquí: está en el detalle de cada ejecución
        ["bi-cash-coin", t("ejecAhorroMes"), formatoAhorroEjecucion(tot.ahorro), "ahorro"],
        ["bi-tag", t("ejecAhorroCaso"), formatoAhorroEjecucion(ahorroPorCaso(tot.ahorro, tot.cantidad_exitosas)), "valor"],
        ["bi-play-circle", t("ejecTotal"), formatoNumero(tot.total, 0), ""],
        ["bi-check-circle", t("ejecExitosas"), formatoNumero(tot.exitosas, 0), "ok"],
        ["bi-x-circle", t("ejecFallidasOtras"), formatoNumero(tot.fallidas, 0) + " / " + formatoNumero(otras, 0), "mal"],
        ["bi-box-seam", t("ejecUnidades"), tot.cantidad === null ? "—" : formatoNumero(tot.cantidad, 0), ""]
    ];
    document.getElementById("ejecNotaAhorro").textContent = datos.mes === datos.mes_actual
        ? t("ejecNotaAhorroCurso", { d: datos.dias_transcurridos, n: datos.dias_mes })
        : t("ejecNotaAhorro");
    document.getElementById("ejecIndicadores").replaceChildren(...indicadores.map(([icono, etiqueta, valor, tono]) => {
        const tarjeta = crear("div", "panel ejec-indicador" + (tono ? " ejec-tono-" + tono : ""));
        const i = document.createElement("i");
        i.className = "bi " + icono;
        i.setAttribute("aria-hidden", "true");
        const textos = crear("div");
        textos.append(crear("strong", "", valor), crear("span", "", etiqueta));
        tarjeta.append(i, textos);
        return tarjeta;
    }));

    // Tabla de ejecuciones
    const cuerpo = document.getElementById("ejecFilas");
    document.getElementById("ejecCuenta").textContent = t("ejecFilas", { n: formatoNumero(datos.total_filas, 0) });
    // Las métricas activas de cada iniciativa siempre se reflejan aquí (no son ejecuciones: llevan la etiqueta «Métrica»)
    const filasMetrica = (datos.pagina || 1) > 1 ? [] : (datos.metricas_por_iniciativa || []).map(m => {
        const fila = crear("tr", "ejec-fila-metrica");
        const ini = crear("th", "");
        ini.scope = "row";
        ini.title = m.codigo + (m.nombre_iniciativa ? " · " + m.nombre_iniciativa : "");
        ini.append(crear("span", "ejec-codigo", m.codigo), crear("span", "ejec-nombre", m.nombre_iniciativa || ""));
        const etiqueta = crear("td");
        etiqueta.append(crear("span", "ejec-estatus ejec-metrica", t("ejecMetrica")));
        const valor = m.valor === null ? "—" : m.categoria === "ahorro" ? formatoAhorroEjecucion(m.valor) : formatoNumero(m.valor, m.valor % 1 ? 2 : 0);
        const nombre = crear("td", "", m.metrica + " · " + t(m.capa === 3 ? "ejecMetricaGlobal" : "ejecMetricaIniciativa"));
        nombre.title = m.error || "";
        fila.append(ini, nombre, etiqueta,
            crear("td", "num ejec-ahorro", valor), (() => {
                const celda = crear("td");
                const boton = crear("button", "btn btn-sm ejec-ver", t("ejecVer"));
                boton.type = "button";
                boton.addEventListener("click", () => abrirDetalleMetrica(m));
                celda.append(boton);
                return celda;
            })());
        return fila;
    });
    if (!datos.ejecuciones.length) {
        const fila = crear("tr");
        const celda = crear("td", "ejec-vacio", datos.cerrado ? t("ejecMesCerrado", { fecha: formatoFechaHora(datos.cerrado_en) })
            : filtrado ? t("ejecVacioFiltro") : t("ejecVacio"));
        celda.colSpan = 5;
        fila.append(celda);
        cuerpo.replaceChildren(...filasMetrica, fila);
    } else {
        cuerpo.replaceChildren(...filasMetrica, ...datos.ejecuciones.map(e => {
            const fila = crear("tr");
            const ini = crear("th", "");
            ini.scope = "row";
            ini.title = e.codigo + (e.nombre ? " · " + e.nombre : "");
            ini.append(crear("span", "ejec-codigo", e.codigo), crear("span", "ejec-nombre", nombreIniciativaCorto(e)));
            const estatus = crear("td");
            estatus.append(chipEstatus(e.estatus));
            const detalle = crear("td");
            const tieneDetalle = e.detalle !== null && e.detalle !== undefined && !(typeof e.detalle === "object" && !Object.keys(e.detalle).length);
            // Siempre hay algo que ver: el cálculo de la ejecución (y el detalle de PRISMA si lo trae)
            const boton = crear("button", "btn btn-sm ejec-ver", t("ejecVer"));
            boton.title = tieneDetalle ? "" : t("ejecSinDetalle");
            boton.type = "button";
            boton.addEventListener("click", () => abrirDetalleEjecucion(e));
            detalle.append(boton);
            // En la tabla solo lo esencial; casos, tiempos, costos y métricas están dentro del detalle
            const p = e.planilla || {};
            fila.append(ini, crear("td", "", formatoFechaHora(e.fecha_ejecucion)), estatus,
                crear("td", "num ejec-ahorro", formatoAhorroEjecucion(p.ahorro)), detalle);
            return fila;
        }));
    }
    etiquetarCeldas(cuerpo);
    document.getElementById("ejecPagina").textContent = t("ejecPagina", { p: datos.pagina, n: datos.total_paginas });
    document.getElementById("ejecAnterior").disabled = datos.pagina <= 1;
    document.getElementById("ejecSiguiente").disabled = datos.pagina >= datos.total_paginas;

    // Resultado del mes por iniciativa
    const porIniciativa = document.getElementById("ejecPorIniciativa");
    if (!datos.por_iniciativa.length) {
        const fila = crear("tr");
        const celda = crear("td", "ejec-vacio", filtrado ? t("ejecVacioFiltro") : t("ejecVacio"));
        celda.colSpan = 10;
        fila.append(celda);
        porIniciativa.replaceChildren(fila);
        return;
    }
    porIniciativa.replaceChildren(...datos.por_iniciativa.map(r => {
        const fila = crear("tr");
        const ini = crear("th", "");
        ini.scope = "row";
        ini.title = r.codigo + (r.nombre ? " · " + r.nombre : "");
        ini.append(crear("span", "ejec-codigo", r.codigo), crear("span", "ejec-nombre", nombreIniciativaCorto(r)));
        if (r.sin_ejecuciones) ini.append(crear("span", "ejec-nombre", t("ejecSinEjecuciones")));
        fila.append(ini,
            crear("td", "num", formatoNumero(r.total, 0)),
            crear("td", "num ejec-ok", formatoNumero(r.exitosas, 0)),
            crear("td", "num ejec-mal", formatoNumero(r.fallidas, 0)),
            crear("td", "num", formatoNumero(r.parciales + r.canceladas + r.timeout, 0)),
            crear("td", "num", r.cantidad === null ? "—" : formatoNumero(r.cantidad, 0)),
            crear("td", "num", formatoAhorroEjecucion(r.ahorro === null ? null : r.exitosas ? r.ahorro / r.exitosas : 0)),
            crear("td", "num", formatoAhorroEjecucion(ahorroPorCaso(r.ahorro, r.cantidad_exitosas))),
            crear("td", "num", formatoHorasEjecucion(r.horas)),
            crear("td", "num", formatoMinutosEjecucion(r.minutos)),
            crear("td", "num ejec-ahorro", formatoAhorroEjecucion(r.ahorro)));
        return fila;
    }));
    etiquetarCeldas(porIniciativa);
    ajustarAltoEjecuciones();
}

// El panel de ejecuciones ocupa el alto que queda en la pantalla: se ve completo sin bajar
// y la tabla se desplaza por dentro. En celulares y pantallas muy bajas sigue el flujo normal.
function ajustarAltoEjecuciones() {
    ajustarAlto(document.getElementById("vista-ejecuciones"), ".ejec-panel", "ejec-panel-ajustado");
}
// Lo mismo en el Detalle por iniciativa: la lista y el detalle se desplazan por dentro
function ajustarAltoIniciativas() {
    ajustarAlto(document.getElementById("vista-resultados"), ".iniciativas-cuerpo", "iniciativas-cuerpo-ajustado");
}
function ajustarAlto(vista, selector, clase) {
    const panel = vista?.querySelector(selector);
    if (!panel) return;
    if (vista.hidden || window.innerWidth < 768 || window.innerHeight < 480) {
        panel.style.height = "";
        panel.classList.remove(clase);
        return;
    }
    const arriba = panel.getBoundingClientRect().top + window.scrollY;
    panel.style.height = Math.max(300, Math.floor(window.innerHeight - arriba - 12)) + "px";
    panel.classList.add(clase);
}
// Detalle global: la comparación mensual ocupa justo el alto que queda visible debajo del ahorro total,
// para verlas completas al abrir la página. Si queda muy poco alto, usan el alto de la pantalla (se ven al bajar).
function ajustarAltoComparaciones() {
    const comparaciones = document.querySelector(".comparaciones");
    if (!comparaciones) return;
    const vista = document.getElementById("vista-ejecutivo");
    if (vista?.hidden || window.innerWidth < 768 || window.innerHeight < 520) {
        comparaciones.style.removeProperty("--alto-comparaciones");
        return;
    }
    const arriba = comparaciones.getBoundingClientRect().top + window.scrollY;
    const libre = Math.floor(window.innerHeight - arriba - 12);
    if (libre >= 340) comparaciones.style.setProperty("--alto-comparaciones", Math.min(libre, 736) + "px");
    else comparaciones.style.removeProperty("--alto-comparaciones");
}
window.addEventListener("resize", () => { ajustarAltoEjecuciones(); ajustarAltoIniciativas(); ajustarAltoComparaciones(); });
// El alto del ahorro total cambia al cargar los datos y las fuentes
if (window.ResizeObserver) {
    const heroe = document.querySelector(".ahorro-heroe");
    if (heroe) new ResizeObserver(() => ajustarAltoComparaciones()).observe(heroe);
}

["ejecMes", "ejecIniciativa", "ejecEstatus"].forEach(id => document.getElementById(id).addEventListener("change", () => {
    ejecuciones.pagina = 1;
    cargarEjecuciones();
}));
document.getElementById("ejecAnterior").addEventListener("click", () => {
    if (ejecuciones.pagina > 1) { ejecuciones.pagina--; cargarEjecuciones(); }
});
document.getElementById("ejecSiguiente").addEventListener("click", () => {
    if (ejecuciones.datos && ejecuciones.pagina < ejecuciones.datos.total_paginas) { ejecuciones.pagina++; cargarEjecuciones(); }
});

// ---------- Gráficas ----------
// Tope de la escala: un número redondo que deja aire después de la barra más larga
function topeEscala(maximo) {
    if (maximo <= 0) return 1;
    const potencia = 10 ** Math.floor(Math.log10(maximo * 1.4));
    return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(n => n * potencia >= maximo * 1.4) * potencia;
}

// Un slide por grupo Global con sus 8 proyectos de mayor valor
function pintarGraficaGlobales(metricas) {
    const MAXIMO_BARRAS = 8;
    const pista = document.getElementById("graficaMetricasGlobales");
    pista.replaceChildren();
    const grupos = new Map();
    metricas.filter(metrica => metrica.tipo_resultado === "global").forEach(metrica => {
        const nombre = metrica.grupo_global_nombre || metrica.nombre || "Global";
        const clave = claveGrupo(metrica);
        if (!grupos.has(clave)) {
            grupos.set(clave, {
                nombre,
                categoria: categoriaDeMetrica({ nombre, descripcion: metrica.grupo_global_descripcion })?.clave,
                proyectos: new Map()
            });
        }
        const proyectos = grupos.get(clave).proyectos;
        const claveProyecto = claveDeProyecto(metrica);
        if (!proyectos.has(claveProyecto)) {
            proyectos.set(claveProyecto, { nombre: datosProyecto(metrica.proyecto_nombre).nombre, valores: [] });
        }
        proyectos.get(claveProyecto).valores.push(valorDe(metrica));
    });

    const orden = ["ahorro", "horas", "ejecuciones", "playbooks"];
    const posicion = categoria => orden.includes(categoria) ? orden.indexOf(categoria) : orden.length;
    const graficas = [...grupos.values()].map(grupo => ({
        ...grupo,
        proyectos: [...grupo.proyectos.values()]
            .filter(proyecto => proyecto.valores.every(valor => valor !== null))
            .map(proyecto => {
                const suma = proyecto.valores.reduce((a, b) => a + b, 0);
                return { nombre: proyecto.nombre, valor: grupo.categoria === "ahorro" ? convertir(suma) : suma };
            })
            .sort((a, b) => b.valor - a.valor)
    })).filter(grupo => grupo.proyectos.length)
        .sort((a, b) => posicion(a.categoria) - posicion(b.categoria) || a.nombre.localeCompare(b.nombre, "es"));

    if (!graficas.length) {
        pista.append(crear("p", "vacio", t("sinGraficas")));
        return;
    }
    graficas.forEach(grupo => {
        const visibles = grupo.proyectos.slice(0, MAXIMO_BARRAS);
        const tope = topeEscala(Math.max(...visibles.map(proyecto => Math.abs(proyecto.valor))));
        const grafica = crear("article", "grafica");
        const titulo = crear("h3", "", grupo.nombre + (grupo.proyectos.length > visibles.length
            ? " · " + t("deTotal", { a: visibles.length, b: grupo.proyectos.length }) : ""));
        titulo.title = grupo.nombre;
        const filas = crear("ol", "grafica-filas");
        visibles.forEach(proyecto => {
            const fila = crear("li", "grafica-fila");
            fila.title = proyecto.nombre + ": " + (grupo.categoria === "ahorro"
                ? prefijoMoneda() + " " + formatoNumero(proyecto.valor)
                : formatoCategoria(grupo.categoria, proyecto.valor));
            const zona = crear("div", "grafica-zona");
            const barra = crear("span", "grafica-barra" + (proyecto.valor < 0 ? " grafica-barra-negativa" : ""));
            barra.style.width = "calc((100% - var(--espacio-valor)) * " + Math.abs(proyecto.valor) / tope + ")";
            zona.append(barra, crear("span", "grafica-valor", formatoCompacto(grupo.categoria, proyecto.valor)));
            fila.append(crear("span", "grafica-nombre", proyecto.nombre), zona);
            filas.append(fila);
        });
        const escala = crear("div", "grafica-escala");
        escala.setAttribute("aria-hidden", "true");
        [0, .25, .5, .75, 1].forEach(fraccion => {
            const marca = crear("span", "", formatoCompacto(null, tope * fraccion));
            marca.style.left = fraccion * 100 + "%";
            escala.append(marca);
        });
        const cuerpo = crear("div", "grafica-cuerpo");
        cuerpo.append(escala, filas);
        grafica.append(titulo, cuerpo);
        pista.append(grafica);
    });
}

// ---------- Meses: inicio del contador, ritmo de ahorro y bloque del mes ----------
function claveMes(mes) {
    const anio = mes instanceof Date ? mes.getFullYear() : mes.anio;
    const numero = mes instanceof Date ? mes.getMonth() + 1 : mes.mes;
    return anio + "-" + String(numero).padStart(2, "0");
}

function mesDeClave(clave) {
    const [anio, mes] = clave.split("-").map(Number);
    return { anio, mes };
}

function nombreMes(clave, conAnio = true) {
    const { anio, mes } = mesDeClave(clave);
    const texto = new Date(anio, mes - 1, 1).toLocaleDateString(locale(), conAnio ? { month: "long", year: "numeric" } : { month: "long" });
    return texto.charAt(0).toLocaleUpperCase(locale()) + texto.slice(1);
}

function mesAnterior(clave) {
    const { anio, mes } = mesDeClave(clave);
    return mes === 1 ? (anio - 1) + "-12" : anio + "-" + String(mes - 1).padStart(2, "0");
}

function mesesDisponibles() {
    const serie = estado.horas?.disponible && Array.isArray(estado.horas.meses) ? estado.horas.meses : [];
    if (serie.length) return serie.map(claveMes);
    // Sin serie de PRISMA: los últimos 12 meses
    const claves = [];
    const fecha = new Date();
    for (let i = 0; i < 12; i++) {
        claves.unshift(claveMes(fecha));
        fecha.setDate(1);
        fecha.setMonth(fecha.getMonth() - 1);
    }
    return claves;
}

// El contador empieza con la primera iniciativa implementada que entrega PRISMA;
// si no se conoce, el primer día del primer mes con mediciones
function inicioContador() {
    if (estado.inicioContador) {
        const [anio, mes, dia] = estado.inicioContador.split("-").map(Number);
        return new Date(anio, mes - 1, dia);
    }
    const serie = estado.horas?.disponible && Array.isArray(estado.horas.meses) ? estado.horas.meses : [];
    return serie.length ? new Date(serie[0].anio, serie[0].mes - 1, 1) : null;
}

function pintarRitmos(totalAhorro) {
    const inicio = inicioContador();
    const ids = ["ritmoMinuto", "ritmoHora", "ritmoDia", "ritmoMes"];
    document.getElementById("inicioContador").textContent = inicio
        ? t("inicioContador", { fecha: inicio.toLocaleDateString(locale(), { day: "numeric", month: "long", year: "numeric" }) })
        : t("sinInicio");
    const segundos = inicio ? (Date.now() - inicio.getTime()) / 1000 : 0;
    if (totalAhorro === null || segundos <= 0) {
        ids.forEach(id => { document.getElementById(id).textContent = "—"; });
        return;
    }
    const porSegundo = totalAhorro / segundos;
    const meses = segundos / (365.25 / 12 * 86400);
    [porSegundo * 60, porSegundo * 3600, porSegundo * 86400, totalAhorro / Math.max(meses, 1)]
        .forEach((valor, indice) => { document.getElementById(ids[indice]).textContent = formatoMoneda(valor, true); });
}

function pintarSelectorMes() {
    const claves = mesesDisponibles();
    if (!claves.includes(estado.mesSeleccionado)) {
        const actual = claveMes(new Date());
        estado.mesSeleccionado = claves.includes(actual) ? actual : claves[claves.length - 1];
    }
    const select = document.getElementById("selectorMes");
    select.replaceChildren(...[...claves].reverse().map(clave => {
        const opcion = crear("option", "", nombreMes(clave));
        opcion.value = clave;
        opcion.selected = clave === estado.mesSeleccionado;
        return opcion;
    }));
}

document.getElementById("selectorMes").addEventListener("change", evento => {
    estado.mesSeleccionado = evento.target.value;
    pintarMes();
});

// Suma por categoría (ahorro, ejecuciones, horas, playbooks) de los grupos Globales de un periodo
function totalesPorCategoria(grupos, resultado) {
    const totales = {};
    (resultado?.valores || []).forEach(item => {
        const grupo = grupos.find(g => g.id === item.grupo_id);
        const categoria = grupo && categoriaDeMetrica({ nombre: grupo.nombre, descripcion: grupo.descripcion })?.clave;
        if (!categoria || item.valor === null || item.valor === undefined) return;
        totales[categoria] = (totales[categoria] || 0) + Number(item.valor);
    });
    return totales;
}

// Lo generado en un mes = acumulado al cierre del mes − acumulado al cierre del mes anterior
function generadoEnMes(cierre, cierreAnterior) {
    const resultado = {};
    Object.keys(cierre).forEach(categoria => {
        resultado[categoria] = cierreAnterior && categoria in cierreAnterior ? cierre[categoria] - cierreAnterior[categoria] : null;
    });
    return resultado;
}

async function cargarMes(clave) {
    if (estado.meses.has(clave)) return;
    estado.meses.set(clave, { cargando: true });
    try {
        // Dos meses: el elegido y el anterior, más la base (dos meses antes) para comparar lo generado en cada uno
        const respuesta = await fetch(API_INICIO + "/dashboard/evolucion-mensual?hasta=" + clave + "&meses=2&capa=3", {
            headers: { Authorization: "Bearer " + tokenInicio },
            signal: AbortSignal.timeout(60000)
        });
        if (!respuesta.ok) throw new Error("error " + respuesta.status);
        const datos = await respuesta.json();
        const delMes = buscado => (datos.resultados || []).find(r => claveMes(r) === buscado);
        const base = datos.base ? totalesPorCategoria(datos.grupos, datos.base) : null;
        const previo = delMes(mesAnterior(clave)) ? totalesPorCategoria(datos.grupos, delMes(mesAnterior(clave))) : null;
        const actual = totalesPorCategoria(datos.grupos, delMes(clave));
        estado.meses.set(clave, {
            acumulado: actual,
            actual: generadoEnMes(actual, previo),
            anterior: previo ? generadoEnMes(previo, base) : {}
        });
    } catch (error) {
        console.error("No se pudo cargar el mes " + clave + ":", error);
        estado.meses.set(clave, { error: true });
    }
    if (estado.mesSeleccionado === clave) pintarMes();
}

function pintarMes() {
    const clave = estado.mesSeleccionado;
    if (!clave) return;
    const datos = estado.meses.get(clave);
    if (!datos) {
        cargarMes(clave);
        return pintarMes();
    }
    const serie = estado.horas?.disponible && Array.isArray(estado.horas.meses) ? estado.horas.meses : [];
    const horasSerie = serie.find(mes => claveMes(mes) === clave);
    const horasSerieAnterior = serie.find(mes => claveMes(mes) === mesAnterior(clave));
    document.getElementById("estadoMes").textContent = datos.cargando ? t("cargandoMes") : datos.error ? t("errorMes") : t("mesPie");

    document.querySelectorAll("#bloqueMes .mes-tarjeta").forEach(tarjeta => {
        const categoria = tarjeta.dataset.categoria;
        let valor = datos.actual?.[categoria] ?? null;
        let previo = datos.anterior?.[categoria] ?? null;
        // Las horas también salen de la serie mensual de PRISMA si no hay un grupo de horas
        if (categoria === "horas" && valor === null && horasSerie) {
            valor = horasSerie.horas;
            previo = horasSerieAnterior ? horasSerieAnterior.horas : null;
        }
        tarjeta.querySelector(".mes-valor").textContent = datos.cargando ? "…" : formatoCategoria(categoria, valor);
        const acumulado = datos.acumulado?.[categoria] ?? (categoria === "horas" && horasSerie ? horasSerie.acumulado : null);
        tarjeta.querySelector(".mes-acumulado").textContent = datos.cargando || datos.error || acumulado === null || acumulado === undefined
            ? "" : t("horasAcumuladas", { valor: formatoCategoria(categoria, acumulado) });
        const nota = tarjeta.querySelector(".mes-nota");
        nota.removeAttribute("data-direccion");
        if (datos.cargando || datos.error) {
            nota.textContent = "";
        } else if (valor === null) {
            nota.textContent = t("sinDatoMes");
        } else if (clave === claveMes(new Date())) {
            // Un mes a medias no se compara con un mes completo
            const hoy = new Date();
            nota.textContent = t("mesEnCurso", { d: hoy.getDate() - 1, // días completos, como api_meses_operacion
                n: new Date(hoy.getFullYear(), hoy.getMonth() + 1, 0).getDate() });
        } else if (!previo) {
            nota.textContent = t("sinMesAnterior");
        } else {
            const cambio = (valor - previo) / Math.abs(previo) * 100;
            nota.dataset.direccion = cambio > 0.05 ? "sube" : cambio < -0.05 ? "baja" : "igual";
            nota.textContent = t("vsMesAnterior", {
                cambio: (cambio > 0 ? "+" : "") + cambio.toLocaleString(locale(), { maximumFractionDigits: 1 }) + " %"
            });
        }
    });
}

// ---------- Pintado general ----------
function actualizarIndicadores(metricas, proyectosPrisma, horas) {
    estado.metricas = metricas;
    estado.proyectosPrisma = proyectosPrisma;
    if (horas !== undefined) estado.horas = horas;

    document.getElementById("avisoSinMetricas").hidden = metricas.length > 0;
    const totales = { ahorro: 0, horas: 0, ejecuciones: 0, playbooks: 0 };
    const encontrados = { ahorro: 0, horas: 0, ejecuciones: 0, playbooks: 0 };
    const sinValor = { ahorro: 0, horas: 0, ejecuciones: 0, playbooks: 0 };
    // Los datos suben ejecuciones -> iniciativa -> global; el detalle por iniciativa incluye
    // también las métricas de detalle global de esa iniciativa (el global solo suma las de nivel 3)
    const metricasPorIniciativa = metricas.filter(metrica => [2, 3].includes(Number(metrica.capa || 2)));
    const metricasGlobales = metricas.filter(metrica => Number(metrica.capa || 2) === 3);
    const globales = agruparMetricasGlobales(metricasGlobales);

    metricasGlobales.filter(metrica => metrica.tipo_resultado === "global").forEach(metrica => {
        const categoria = categoriaDeMetrica(metrica);
        if (!categoria) return;
        const valor = valorDe(metrica);
        if (valor === null) {
            sinValor[categoria.clave]++;
            return;
        }
        totales[categoria.clave] += valor;
        encontrados[categoria.clave]++;
    });

    const mostrarTotal = (id, notaId, clave) => {
        document.getElementById(id).textContent = encontrados[clave] ? formatoCategoria(clave, totales[clave]) : "—";
        document.getElementById(notaId).textContent = encontrados[clave]
            ? t(encontrados[clave] === 1 ? "resultadoGlobal" : "resultadosGlobales", { n: encontrados[clave] }) +
                (sinValor[clave] ? " · " + t("sinDatoN", { n: sinValor[clave] }) : "")
            : t("sinResultadoGlobal");
    };

    mostrarTotal("kpiAhorro", "notaAhorro", "ahorro");
    mostrarTotal("kpiEjecuciones", "notaEjecuciones", "ejecuciones");
    document.getElementById("kpiProyectos").textContent = formatoNumero(proyectosPrisma);
    // Ejecuciones que las iniciativas reportaron a PRISMA desde el inicio (no estimadas)
    const reportadas = estado.ejecucionesPrisma;
    document.getElementById("kpiExito").textContent = reportadas?.total
        ? formatoNumero(reportadas.exitosas / reportadas.total * 100, 1) + " %" : "—";
    document.getElementById("notaExito").textContent = reportadas?.total
        ? t("exitoNota", { a: formatoNumero(reportadas.exitosas, 0), b: formatoNumero(reportadas.total, 0) })
        : t("sinEjecucionesPrisma");

    pintarRitmos(encontrados.ahorro ? totales.ahorro : null);
    pintarSelectorMes();
    pintarMes();
    pintarResultadosPorProyecto(metricasPorIniciativa, "resultadosPorProyecto");
    // El carrusel muestra solo lo que no está ya en la cifra principal ni en los totales acumulados
    const enIndicadores = new Set(Object.keys(totales));
    pintarTotalesGlobales(globales.filter(grupo => !enIndicadores.has(categoriaDeMetrica(grupo)?.clave)),
        metricasGlobales.filter(metrica => metrica.tipo_resultado !== "global"));
    pintarTablaProyectos(metricasGlobales);
    pintarGraficaGlobales(metricasGlobales);
    actualizarCarruseles();
}

// ---------- Carga de datos ----------
function cerrarSesionVencida() {
    sessionStorage.removeItem("token");
    sessionStorage.removeItem("usuario");
    window.location.replace("../auth/login.html");
}

// Para servidores sin /dashboard/resumen: calcula cada métrica por separado
async function cargarResumenCompatible() {
    const opciones = { headers: { Authorization: "Bearer " + tokenInicio } };
    const [respuestaMetricas, respuestaProyectos] = await Promise.all([
        fetch(API_INICIO + "/calculos", opciones),
        fetch(API_INICIO + "/proyectos", opciones)
    ]);

    if ([401, 403].includes(respuestaMetricas.status) || [401, 403].includes(respuestaProyectos.status)) {
        cerrarSesionVencida();
        return false;
    }
    if (!respuestaMetricas.ok) {
        mostrarErrorInicio(t("errorMetricas", { n: respuestaMetricas.status }));
        return false;
    }

    const [todasLasMetricas, listaProyectos] = await Promise.all([
        respuestaMetricas.json(),
        respuestaProyectos.ok ? respuestaProyectos.json() : Promise.resolve(null)
    ]);
    const paisesPorProyecto = new Map((listaProyectos || []).map(proyecto => [String(proyecto.id), proyecto.pais_nombre]));
    const activas = todasLasMetricas.filter(m => m.estado === "activa");
    const totalProyectos = listaProyectos ? listaProyectos.length : null;

    const resultados = await Promise.all(activas.map(async metrica => {
        const base = {
            ...metrica,
            pais_nombre: metrica.pais_nombre || paisesPorProyecto.get(String(metrica.proyecto_id)),
            tipo_resultado: metrica.tipo_resultado || "unica"
        };
        try {
            const respuesta = await fetch(API_INICIO + "/calculos/previsualizar", {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: "Bearer " + tokenInicio },
                body: JSON.stringify({ proyecto_id: metrica.proyecto_id, ecuacion: metrica.ecuacion })
            });
            if (respuesta.status === 401) {
                cerrarSesionVencida();
                return null;
            }
            const resultado = await respuesta.json();
            return respuesta.ok
                ? { ...base, valor: resultado.resultado, error: null }
                : { ...base, valor: null, error: t("errorCalcular") };
        } catch (error) {
            console.error("No se pudo calcular la métrica " + metrica.nombre + ":", error);
            return { ...base, valor: null, error: t("errorConectarMetrica") };
        }
    }));

    const metricasCalculadas = resultados.filter(Boolean);
    actualizarIndicadores(metricasCalculadas, totalProyectos, null);
    guardarCacheResumen({ metricas: metricasCalculadas, proyectos_prisma: totalProyectos, horas_ahorradas_acumuladas: null });
    return true;
}

function guardarCacheResumen(datos) {
    try {
        sessionStorage.setItem(claveCacheResumen, JSON.stringify({ version: 9, actualizado_en: Date.now(), datos }));
    } catch (error) {
        console.warn("No se pudo guardar la copia temporal del resumen:", error);
    }
}

function cargarCacheResumen() {
    try {
        const cache = JSON.parse(sessionStorage.getItem(claveCacheResumen) || "null");
        if (!cache || cache.version !== 9 || !cache.datos || !Array.isArray(cache.datos.metricas)) {
            sessionStorage.removeItem(claveCacheResumen);
            return false;
        }
        estado.inicioContador = cache.datos.inicio_contador || null;
        estado.ejecucionesPrisma = cache.datos.ejecuciones_prisma || null;
        actualizarIndicadores(cache.datos.metricas, cache.datos.proyectos_prisma, cache.datos.horas_ahorradas_acumuladas || null);
        actualizarEstadoResumen("estadoGuardados", { hora: cache.actualizado_en });
        return true;
    } catch (error) {
        console.warn("No se pudo leer la copia temporal del resumen:", error);
        sessionStorage.removeItem(claveCacheResumen);
        return false;
    }
}

async function cargarHorasAhorradasAcumuladas() {
    try {
        const respuesta = await fetch(API_INICIO + "/dashboard/horas-ahorradas-acumuladas", {
            headers: { Authorization: "Bearer " + tokenInicio }
        });
        if (respuesta.status === 401 || respuesta.status === 403) return cerrarSesionVencida();
        if (!respuesta.ok) return;
        const datos = await respuesta.json();
        if (estado.metricas) actualizarIndicadores(estado.metricas, estado.proyectosPrisma, datos || null);
        else estado.horas = datos || null;
        try {
            const cache = JSON.parse(sessionStorage.getItem(claveCacheResumen) || "null");
            if (cache && cache.datos) {
                cache.datos.horas_ahorradas_acumuladas = datos || null;
                sessionStorage.setItem(claveCacheResumen, JSON.stringify(cache));
            }
        } catch (error) {
            console.warn("No se pudo actualizar el cache de horas ahorradas:", error);
        }
    } catch (error) {
        console.error("No se pudo cargar horas ahorradas acumuladas:", error);
    }
}

async function cargarResumen() {
    if (!tokenInicio || resumenCargando) return;
    resumenCargando = true;
    ultimaCarga = Date.now();
    // Los meses se vuelven a pedir con cada actualización
    estado.meses.clear();
    const habiaCache = cargarCacheResumen();
    actualizarEstadoResumen(habiaCache ? "estadoActualizando" : "estadoCargando");
    try {
        // Sin límite de espera, una respuesta colgada bloquearía las actualizaciones siguientes
        const respuesta = await fetch(API_INICIO + "/dashboard/resumen", {
            headers: { Authorization: "Bearer " + tokenInicio },
            signal: AbortSignal.timeout(60000)
        });
        if (respuesta.status === 401 || respuesta.status === 403) return cerrarSesionVencida();
        if (respuesta.status === 404) {
            const actualizado = await cargarResumenCompatible();
            if (actualizado) actualizarEstadoResumen("estadoActualizado", { hora: Date.now() });
            else actualizarEstadoResumen(habiaCache ? "estadoNoActualizado" : null);
            return;
        }
        if (!respuesta.ok) {
            if (!habiaCache) mostrarErrorInicio(t("errorResultados", { n: respuesta.status }));
            actualizarEstadoResumen(habiaCache ? "estadoNoActualizado" : null);
            return;
        }

        const datos = await respuesta.json();
        const horas = datos.horas_ahorradas_acumuladas || null;
        estado.inicioContador = datos.inicio_contador || null;
        estado.ejecucionesPrisma = datos.ejecuciones_prisma || null;
        actualizarIndicadores(datos.metricas, datos.proyectos_prisma, horas || undefined);
        guardarCacheResumen({ metricas: datos.metricas, proyectos_prisma: datos.proyectos_prisma, horas_ahorradas_acumuladas: horas,
            inicio_contador: estado.inicioContador, ejecuciones_prisma: estado.ejecucionesPrisma });
        if (!horas) cargarHorasAhorradasAcumuladas();
        cargarEjecucionesMes();
        actualizarEstadoResumen("estadoActualizado", { hora: Date.now() });
    } catch (error) {
        console.error("No se pudo cargar el resumen:", error);
        if (!habiaCache) mostrarErrorInicio(t("errorServidor"));
        actualizarEstadoResumen(habiaCache ? "estadoSinConexion" : null);
    } finally {
        resumenCargando = false;
    }
}

if (transicionInicio) {
    window.setTimeout(() => {
        document.documentElement.classList.add("transicion-saliendo");
        window.setTimeout(() => {
            document.documentElement.classList.remove("transicion-entrada", "transicion-saliendo");
            document.body.style.overflow = "";
        }, duracionTransicionInicioMs < 300 ? 150 : 700);
    }, duracionTransicionInicioMs);
}

aplicarTextosFijos();
mostrarVista();
actualizarNotaTasa();
pintarMonedas();
if (tokenInicio) cargarTiposCambio();
cargarResumen();
// Cada 15 minutos por reloj: si el equipo estuvo suspendido, se actualiza en cuanto vuelve
window.setInterval(() => {
    if (Date.now() - ultimaCarga >= INTERVALO_ACTUALIZACION_RESUMEN) cargarResumen();
}, 5000);
