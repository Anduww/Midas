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
    anioSeleccionado: null,
    anios: new Map(), // 2026 -> { cargando, error, actual, anterior, hastaMes }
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
    mostrarVista(false);
    if (estado.estadoClave) actualizarEstadoResumen(estado.estadoClave, estado.estadoDatos);
    if (estado.metricas) actualizarIndicadores(estado.metricas, estado.proyectosPrisma, estado.horas);
    actualizarNotaTasa();
    pintarMonedas();
}

document.getElementById("selectorIdioma").value = idioma;
document.getElementById("selectorIdioma").addEventListener("change", evento => {
    idioma = evento.target.value;
    localStorage.setItem("midas.idioma", idioma);
    repintar();
});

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
    ejecuciones: ["navEjecucion", "subEjecucion"]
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

function categoriaDeMetrica(metrica) {
    const texto = [
        metrica.nombre,
        metrica.descripcion,
        metrica.grupo_global_nombre,
        metrica.grupo_global_descripcion
    ].filter(Boolean).join(" ").toLocaleLowerCase();
    return categoriasResumen.find(categoria => categoria.patrones.test(texto));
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
        { icono: "bi-cash-coin", etiqueta: t("ahorroEjecucionesMes"), valor: mes?.ahorro ?? null, categoria: "ahorro" },
        { icono: "bi-person-check", etiqueta: t("ejecHorasMes"), valor: mes?.horas ?? null, categoria: "horas" },
        { icono: "bi-stopwatch", etiqueta: t("ejecMinutosMes"), valor: mes?.minutos ?? null, decimales: 0, sufijo: " min" },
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
        else grafica.replaceChildren(crear("p", "vacio", t("sinDetalleDias")));
        const filasUltimas = (datosMes.ejecuciones || []).slice(0, 12);
        if (!filasUltimas.length) { lista.replaceChildren(crear("li", "vacio", t("sinDetalleDias"))); return; }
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
        cabecera.append(textos, ver);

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
            ultima_lectura: datos.ultima_lectura, por_iniciativa: datos.por_iniciativa, ultimo_mes: datos.ultimo_mes_por_iniciativa || {} };
        if (vistaIniciativas.idContenedor) pintarResultadosPorProyecto(vistaIniciativas.metricas, vistaIniciativas.idContenedor);
    } catch (error) {
        console.warn("No se pudieron cargar las ejecuciones del mes:", error);
    }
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

function abrirDetalleEjecucion(fila) {
    const cuerpo = document.getElementById("cuerpoDetalleEjecucion");
    const lista = crear("dl", "ejec-detalle");
    const agregar = (clave, valor) => {
        lista.append(crear("dt", "", clave));
        const dd = crear("dd", "");
        if (valor !== null && typeof valor === "object") {
            dd.append(crear("pre", "", JSON.stringify(valor, null, 2)));
        } else {
            dd.textContent = valor === null || valor === undefined || valor === "" ? "—" : String(valor);
        }
        lista.append(dd);
    };
    agregar(t("colIniciativa"), fila.codigo + " · " + nombreIniciativaCorto(fila));
    agregar(t("colFecha"), formatoFechaHora(fila.fecha_ejecucion));
    agregar(t("colEstatus"), t("est_" + fila.estatus));
    agregar(t("colCantidad"), fila.cantidad === null ? null : formatoNumero(fila.cantidad, 2));
    agregar(t("colAhorroEjecucion"), formatoAhorroEjecucion(fila.ahorro));
    agregar(t("colAhorroCaso"), formatoAhorroEjecucion(fila.ahorro_por_caso));
    agregar(t("colHorasEjecucion"), formatoHorasEjecucion(fila.horas));
    agregar(t("colMinutosEjecucion"), formatoMinutosEjecucion(fila.minutos));
    if (fila.detalle && typeof fila.detalle === "object" && !Array.isArray(fila.detalle)) {
        Object.entries(fila.detalle).forEach(([clave, valor]) => agregar(clave, valor));
    } else if (fila.detalle !== null && fila.detalle !== undefined) {
        agregar(t("colDetalle"), fila.detalle);
    }
    cuerpo.replaceChildren(lista);
    bootstrap.Modal.getOrCreateInstance(document.getElementById("modalDetalleEjecucion")).show();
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
        ["bi-cash-coin", t("ejecAhorroMes"), formatoAhorroEjecucion(tot.ahorro), "ahorro"],
        ["bi-person-check", t("ejecHorasMes"), formatoHorasEjecucion(tot.horas), "valor"],
        ["bi-stopwatch", t("ejecMinutosMes"), formatoMinutosEjecucion(tot.minutos), "valor"],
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
    if (!datos.ejecuciones.length) {
        const fila = crear("tr");
        const celda = crear("td", "ejec-vacio", datos.cerrado ? t("ejecMesCerrado", { fecha: formatoFechaHora(datos.cerrado_en) })
            : filtrado ? t("ejecVacioFiltro") : t("ejecVacio"));
        celda.colSpan = 9;
        fila.append(celda);
        cuerpo.replaceChildren(fila);
    } else {
        cuerpo.replaceChildren(...datos.ejecuciones.map(e => {
            const fila = crear("tr");
            const ini = crear("th", "");
            ini.scope = "row";
            ini.title = e.codigo + (e.nombre ? " · " + e.nombre : "");
            ini.append(crear("span", "ejec-codigo", e.codigo), crear("span", "ejec-nombre", nombreIniciativaCorto(e)));
            const estatus = crear("td");
            estatus.append(chipEstatus(e.estatus));
            const detalle = crear("td");
            const tieneDetalle = e.detalle !== null && e.detalle !== undefined && !(typeof e.detalle === "object" && !Object.keys(e.detalle).length);
            const boton = crear("button", "btn btn-sm ejec-ver", tieneDetalle ? t("ejecVer") : t("ejecSinDetalle"));
            boton.type = "button";
            boton.addEventListener("click", () => abrirDetalleEjecucion(e));
            detalle.append(boton);
            fila.append(ini, crear("td", "", formatoFechaHora(e.fecha_ejecucion)), estatus,
                crear("td", "num", e.cantidad === null ? "—" : formatoNumero(e.cantidad, 2)),
                crear("td", "num ejec-ahorro", formatoAhorroEjecucion(e.ahorro)),
                crear("td", "num", formatoAhorroEjecucion(e.ahorro_por_caso)),
                crear("td", "num", formatoHorasEjecucion(e.horas)),
                crear("td", "num", formatoMinutosEjecucion(e.minutos)), detalle);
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
        fila.append(ini,
            crear("td", "num", formatoNumero(r.total, 0)),
            crear("td", "num ejec-ok", formatoNumero(r.exitosas, 0)),
            crear("td", "num ejec-mal", formatoNumero(r.fallidas, 0)),
            crear("td", "num", formatoNumero(r.parciales + r.canceladas + r.timeout, 0)),
            crear("td", "num", r.cantidad === null ? "—" : formatoNumero(r.cantidad, 0)),
            crear("td", "num", formatoAhorroEjecucion(r.ahorro_por_ejecucion)),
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
// Detalle global: la comparación anual y la mensual ocupan justo el alto que queda visible debajo del ahorro total,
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
    document.getElementById("tituloMes").textContent = nombreMes(clave, false).toLocaleUpperCase(locale());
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

// ---------- Comparación anual (va primero en el Detalle global) ----------
// Lo generado en el año = acumulado al cierre del último mes − acumulado al cierre del año anterior.
// El año en curso se compara con el mismo período del año anterior (de enero al mismo mes).
function aniosDisponibles() {
    const actual = new Date().getFullYear();
    return [...new Set([...mesesDisponibles().map(clave => mesDeClave(clave).anio), actual])].filter(a => a <= actual).sort();
}

function ultimoMesDelAnio(anio) {
    const hoy = new Date();
    return anio === hoy.getFullYear() ? hoy.getMonth() + 1 : 12;
}

function pintarSelectorAnio() {
    const anios = aniosDisponibles();
    if (!anios.includes(estado.anioSeleccionado)) estado.anioSeleccionado = anios[anios.length - 1];
    const select = document.getElementById("selectorAnio");
    select.replaceChildren(...[...anios].reverse().map(anio => {
        const opcion = crear("option", "", String(anio));
        opcion.value = String(anio);
        opcion.selected = anio === estado.anioSeleccionado;
        return opcion;
    }));
}

document.getElementById("selectorAnio").addEventListener("change", evento => {
    estado.anioSeleccionado = Number(evento.target.value);
    pintarAnio();
});

// Acumulado al cierre del año anterior (base) y al cierre del mes "hasta"
async function acumuladosHasta(clave, meses) {
    const respuesta = await fetch(API_INICIO + "/dashboard/evolucion-mensual?hasta=" + clave + "&meses=" + meses + "&capa=3", {
        headers: { Authorization: "Bearer " + tokenInicio },
        signal: AbortSignal.timeout(90000)
    });
    if (!respuesta.ok) throw new Error("error " + respuesta.status);
    const datos = await respuesta.json();
    const resultados = datos.resultados || [];
    return {
        base: datos.base ? totalesPorCategoria(datos.grupos, datos.base) : null,
        fin: resultados.length ? totalesPorCategoria(datos.grupos, resultados[resultados.length - 1]) : {}
    };
}

// Horas de la serie mensual de PRISMA, por si no hay un grupo de horas
function horasDeSerie(anio, hastaMes) {
    const serie = estado.horas?.disponible && Array.isArray(estado.horas.meses) ? estado.horas.meses : [];
    const meses = serie.filter(m => m.anio === anio && m.mes <= hastaMes);
    return meses.length ? meses.reduce((total, m) => total + (Number(m.horas) || 0), 0) : null;
}

async function cargarAnio(anio) {
    if (estado.anios.has(anio)) return;
    estado.anios.set(anio, { cargando: true });
    const hastaMes = ultimoMesDelAnio(anio);
    const mm = String(hastaMes).padStart(2, "0");
    try {
        const [este, anterior] = await Promise.all([acumuladosHasta(anio + "-" + mm, hastaMes), acumuladosHasta((anio - 1) + "-" + mm, hastaMes)]);
        estado.anios.set(anio, {
            hastaMes,
            acumulado: este.fin,
            actual: generadoEnMes(este.fin, este.base),
            anterior: generadoEnMes(anterior.fin, anterior.base)
        });
    } catch (error) {
        console.error("No se pudo cargar el año " + anio + ":", error);
        estado.anios.set(anio, { error: true, hastaMes });
    }
    if (estado.anioSeleccionado === anio) pintarAnio();
}

function pintarAnio() {
    const anio = estado.anioSeleccionado;
    if (!anio) return;
    const enCurso = anio === new Date().getFullYear();
    document.getElementById("tituloAnio").textContent = t("tituloAnio", { anio });
    const datos = estado.anios.get(anio);
    if (!datos) {
        cargarAnio(anio);
        return pintarAnio();
    }
    const hastaMes = datos.hastaMes || ultimoMesDelAnio(anio);
    // Nombre del mes tal como va dentro de una frase ("enero" en español, "January" en inglés)
    const mesEnFrase = mes => new Date(anio, mes - 1, 1).toLocaleDateString(locale(), { month: "long" });
    const periodo = enCurso ? t("periodoAnio", { desde: mesEnFrase(1), hasta: mesEnFrase(hastaMes) }) : "";
    document.getElementById("estadoAnio").textContent = datos.cargando ? t("cargandoAnio") : datos.error ? t("errorAnio")
        : enCurso ? t("anioPieCurso", { periodo, anterior: anio - 1 }) : t("anioPie", { anterior: anio - 1 });

    document.querySelectorAll("#bloqueAnio .mes-tarjeta").forEach(tarjeta => {
        const categoria = tarjeta.dataset.categoria;
        let valor = datos.actual?.[categoria] ?? null;
        let previo = datos.anterior?.[categoria] ?? null;
        if (categoria === "horas" && valor === null) {
            valor = horasDeSerie(anio, hastaMes);
            previo = horasDeSerie(anio - 1, hastaMes);
        }
        tarjeta.querySelector(".mes-valor").textContent = datos.cargando ? "…" : formatoCategoria(categoria, valor);
        tarjeta.querySelector(".mes-acumulado").textContent = datos.cargando || datos.error || !previo
            ? "" : t("anioAnteriorValor", { anio: anio - 1, valor: formatoCategoria(categoria, previo) });
        const nota = tarjeta.querySelector(".mes-nota");
        nota.removeAttribute("data-direccion");
        if (datos.cargando || datos.error) {
            nota.textContent = "";
        } else if (valor === null) {
            nota.textContent = t("sinDatoAnio");
        } else if (!previo) {
            nota.textContent = t("sinAnioAnterior", { anio: anio - 1 });
        } else {
            const cambio = (valor - previo) / Math.abs(previo) * 100;
            nota.dataset.direccion = cambio > 0.05 ? "sube" : cambio < -0.05 ? "baja" : "igual";
            nota.textContent = t(enCurso ? "vsAnioAnteriorPeriodo" : "vsAnioAnterior", {
                cambio: (cambio > 0 ? "+" : "") + cambio.toLocaleString(locale(), { maximumFractionDigits: 1 }) + " %",
                anio: anio - 1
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
    // Cada vista muestra solo su nivel: los datos suben ejecuciones -> iniciativa -> global,
    // pero los totales globales no se repiten en el detalle por iniciativa
    const metricasPorIniciativa = metricas.filter(metrica => Number(metrica.capa || 2) === 2);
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
    mostrarTotal("kpiHoras", "notaHoras", "horas");
    mostrarTotal("kpiEjecuciones", "notaEjecuciones", "ejecuciones");
    mostrarTotal("kpiPlaybooks", "notaPlaybooks", "playbooks");
    document.getElementById("kpiProyectos").textContent = formatoNumero(proyectosPrisma);
    // Ejecuciones que las iniciativas reportaron a PRISMA desde el inicio (no estimadas)
    const reportadas = estado.ejecucionesPrisma;
    document.getElementById("kpiExito").textContent = reportadas?.total
        ? formatoNumero(reportadas.exitosas / reportadas.total * 100, 1) + " %" : "—";
    document.getElementById("notaExito").textContent = reportadas?.total
        ? t("exitoNota", { a: formatoNumero(reportadas.exitosas, 0), b: formatoNumero(reportadas.total, 0) })
        : t("sinEjecucionesPrisma");

    pintarRitmos(encontrados.ahorro ? totales.ahorro : null);
    pintarSelectorAnio();
    pintarAnio();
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
    estado.anios.clear();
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
