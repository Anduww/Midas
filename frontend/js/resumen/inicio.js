const API_INICIO = "http://localhost:3000";
const INTERVALO_ACTUALIZACION_RESUMEN = 15 * 60 * 1000;
const tokenInicio = sessionStorage.getItem("token");
const usuarioInicio = JSON.parse(sessionStorage.getItem("usuario") || "{}");
const claveCacheResumen = "midas.resumen." + (usuarioInicio.id || usuarioInicio.email || "usuario");
const DURACION_DESLIZAMIENTO = 1400;
let resumenCargando = false;
let ultimaCarga = 0;
let mesSeleccionadoHorasAcumuladas = "";
const etiquetasRolInicio = { admin_super: "Admin Super", admin: "Admin", usuario: "Usuario" };
const categoriasResumen = [
    { clave: "horas", patrones: /\bhoras?\b|\btiempo ahorrado\b/ },
    { clave: "playbooks", patrones: /\bplaybooks?\b/ },
    { clave: "ejecuciones", patrones: /\bejecuciones?\b|\bruns?\b/ },
    { clave: "ahorro", patrones: /\bahorro\b|\bsavings?\b/ }
];
const transicionInicio = document.documentElement.classList.contains("transicion-entrada");
const duracionTransicionInicioMs = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 120 : 650;
let salidaEnCurso = false;

if (!tokenInicio) window.location.replace("../auth/login.html");

document.getElementById("nombreUsuario").textContent = usuarioInicio.nombre || "";
document.getElementById("inicialesUsuario").textContent = String(usuarioInicio.nombre || "?").trim().split(/\s+/).slice(0, 2)
    .map(parte => parte.charAt(0).toLocaleUpperCase("es")).join("") || "?";
document.getElementById("rolUsuario").textContent =
    etiquetasRolInicio[usuarioInicio.rol] || usuarioInicio.rol || "";
const btnPanelAdministracion = document.getElementById("btnPanelAdministracion");
if (usuarioInicio.rol === "usuario") {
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
    document.getElementById("transicionInicioTitulo").textContent = "Cerrando sesión";
    document.getElementById("transicionInicioMensaje").textContent = "Hasta pronto";
    document.documentElement.classList.add("transicion-entrada");
    window.setTimeout(() => {
        window.location.replace("../auth/login.html");
    }, duracionTransicionInicioMs);
});

const vistas = {
    ejecutivo: ["Ahorro global", "Consolida el ahorro de todas las iniciativas de automatización: el total generado por el conjunto."],
    resultados: ["Ahorro por iniciativa", "Consolida el ahorro de todas las ejecuciones de cada iniciativa: el total acumulado por iniciativa."],
    proyectos: ["Ahorro por ejecución", "Detalla el ahorro de cada ejecución: tiempo de ejecución, tiempo que tomaría hacerlo a mano y ahorro obtenido."]
};

function mostrarVista() {
    const clave = window.location.hash.slice(1);
    const vista = Object.hasOwn(vistas, clave) ? clave : "ejecutivo";
    Object.keys(vistas).forEach(nombre => {
        document.getElementById("vista-" + nombre).hidden = nombre !== vista;
    });
    document.querySelectorAll("[data-vista]").forEach(enlace => {
        if (enlace.dataset.vista === vista) enlace.setAttribute("aria-current", "page");
        else enlace.removeAttribute("aria-current");
    });
    document.getElementById("tituloVista").textContent = vistas[vista][0];
    document.getElementById("subtituloVista").textContent = vistas[vista][1];
    window.scrollTo({ top: 0, behavior: "instant" });
    actualizarCarruseles();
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

window.addEventListener("hashchange", mostrarVista);
mostrarVista();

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

function formatoCategoria(clave, valor) {
    return (clave === "ahorro" ? "US$ " : "") + formatoNumero(valor) + (clave === "horas" ? " h" : "");
}

function formatoCompacto(clave, valor) {
    return (clave === "ahorro" ? "US$ " : "") + new Intl.NumberFormat("es-CO", {
        notation: "compact",
        maximumFractionDigits: 1
    }).format(valor).replace("k", "K") + (clave === "horas" ? " h" : "");
}

// Número de la métrica, o null si no se pudo calcular
function valorDe(metrica) {
    if (metrica.error || metrica.valor === null || metrica.valor === undefined) return null;
    return Number.isFinite(Number(metrica.valor)) ? Number(metrica.valor) : null;
}

function mostrarErrorInicio(mensaje) {
    const aviso = document.getElementById("avisoError");
    aviso.textContent = mensaje;
    aviso.hidden = false;
}

function actualizarEstadoResumen(mensaje) {
    document.getElementById("estadoResumen").textContent = mensaje;
}

function formatoNumero(valor) {
    if (valor === null || valor === undefined || !Number.isFinite(Number(valor))) return "—";
    return Number(valor).toLocaleString("es-CO", { maximumFractionDigits: 2 });
}

function datosProyecto(nombre, pais) {
    if (!nombre) return { numero: "", nombre: "Sin proyecto asociado", pais: pais || "" };
    const partes = nombre.split("|").map(parte => parte.trim()).filter(Boolean);
    const numero = partes[0].match(/^\d+/);
    return {
        numero: numero ? numero[0] : "",
        nombre: partes.length < 2 ? nombre.trim() : partes[1],
        pais: pais || ""
    };
}

function claveDeProyecto(metrica) {
    const nombre = datosProyecto(metrica.proyecto_nombre).nombre
        .trim()
        .replace(/\s+/g, " ")
        .toLocaleLowerCase("es");
    if (nombre && nombre !== "sin proyecto asociado") return "nombre:" + nombre;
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

function agruparMetricasGlobales(metricas) {
    const grupos = new Map();
    metricas.filter(metrica => metrica.tipo_resultado === "global").forEach(metrica => {
        const nombre = metrica.grupo_global_nombre || metrica.nombre;
        const clave = metrica.grupo_global_id
            ? "grupo:" + metrica.grupo_global_id
            : "nombre:" + String(nombre || "").trim().toLocaleLowerCase();
        if (!grupos.has(clave)) {
            grupos.set(clave, {
                nombre,
                descripcion: metrica.grupo_global_descripcion || "",
                metricas: []
            });
        }
        const grupo = grupos.get(clave);
        grupo.metricas.push(metrica);
    });

    return [...grupos.values()].map(grupo => {
        const valores = grupo.metricas.map(metrica =>
            metrica.error || metrica.valor === null || metrica.valor === undefined
                ? null
                : Number(metrica.valor));
        const completo = valores.every(valor => valor !== null && Number.isFinite(valor));
        return {
            nombre: grupo.nombre,
            descripcion: grupo.descripcion || grupo.metricas.map(metrica => metrica.descripcion).filter(Boolean).join(" "),
            valor: completo ? valores.reduce((total, valor) => total + valor, 0) : null,
            error: completo ? null : "No se pudieron calcular todas las métricas de este grupo."
        };
    }).sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}

// Ahorro global: una tarjeta por grupo Global (suma) y una por métrica Única (sin sumar)
function pintarTotalesGlobales(globales, unicas) {
    const pista = document.getElementById("resultadosGlobalesTotales");
    pista.replaceChildren();
    const tarjetas = [
        ...globales.map(grupo => ({ ...grupo, clave: categoriaDeMetrica(grupo)?.clave, tipo: "Global · suma del grupo" })),
        ...unicas.map(metrica => ({
            ...metrica,
            valor: valorDe(metrica),
            error: valorDe(metrica) === null ? metrica.error || "Sin dato disponible." : null,
            clave: null, // una Única puede combinar unidades: se muestra el número sin asignarle una
            tipo: "Única",
            proyecto: datosProyecto(metrica.proyecto_nombre).nombre
        }))
    ];
    if (!tarjetas.length) {
        pista.append(crear("p", "vacio", "No hay métricas de ahorro global para mostrar."));
        return;
    }
    tarjetas.forEach(datos => {
        const tarjeta = crear("article", "panel metrica-tarjeta");
        const texto = crear("div");
        texto.append(
            datos.error
                ? crear("div", "metrica-valor metrica-valor-vacio", "No disponible")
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

// Ahorro global por proyecto: suma las mismas métricas Globales que los totales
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
        .sort((a, b) => (b.ejecuciones ?? -1) - (a.ejecuciones ?? -1));
    if (!filas.length) {
        marco.append(crear("p", "vacio", "No hay métricas Globales de ejecuciones, horas o ahorro en el ahorro global."));
        return;
    }
    const tabla = crear("table", "tabla-proyectos");
    const cabecera = crear("tr");
    ["Automatización", "Ejecuciones", "Ahorro HH", "Ahorro US$"].forEach(titulo => {
        const celda = crear("th", "", titulo);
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
        tr.append(nombre, crear("td", "", formatoNumero(fila.ejecuciones)), crear("td", "", formatoNumero(fila.horas)),
            crear("td", "", formatoNumero(fila.ahorro)));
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

function pintarResultadosPorProyecto(metricas, idContenedor = "resultadosPorProyecto") {
    const contenedor = document.getElementById(idContenedor);
    contenedor.replaceChildren();
    if (!metricas.length) {
        contenedor.append(crear("p", "vacio", "No hay métricas activas para mostrar por proyecto."));
        return;
    }
    agruparMetricasPorProyecto(metricas).forEach(proyecto => {
        const datos = datosProyecto(proyecto.nombre, proyecto.pais);
        const tarjeta = crear("article", "panel proyecto");
        const encabezado = crear("div", "proyecto-encabezado");
        const textos = crear("div");
        textos.append(
            crear("h2", "", datos.nombre),
            crear("div", "nota", [datos.numero ? "Proyecto " + datos.numero : "", datos.pais]
                .filter(Boolean).join(" · ") || "País no disponible")
        );
        encabezado.append(crearAro(null, "bi-robot"), textos);
        const metricasEjecucion = proyecto.metricas.filter(metrica =>
            categoriaDeMetrica(metrica)?.clave === "ejecuciones");
        const valoresEjecucion = metricasEjecucion.map(metrica =>
            metrica.error || metrica.valor === null || metrica.valor === undefined
                ? null
                : Number(metrica.valor));
        const ejecuciones = document.createElement("div");
        ejecuciones.className = "proyecto-ejecuciones";
        const etiquetaEjecuciones = document.createElement("span");
        etiquetaEjecuciones.textContent = "Ejecuciones totales";
        const valorEjecuciones = document.createElement("strong");
        valorEjecuciones.textContent = !metricasEjecucion.length
            ? "—"
            : valoresEjecucion.every(valor => valor !== null && Number.isFinite(valor))
                ? formatoNumero(valoresEjecucion.reduce((total, valor) => total + valor, 0))
                : "No disponible";
        ejecuciones.append(etiquetaEjecuciones, valorEjecuciones);
        const lista = document.createElement("div");
        lista.className = "resumen-resultados-lista";
        const globales = new Map();
        proyecto.metricas.forEach(metrica => {
            if (categoriaDeMetrica(metrica)?.clave === "ejecuciones") return;
            if (metrica.tipo_resultado !== "global") {
                agregarResultadoProyecto(lista, metrica.nombre, "Única", metrica);
                return;
            }
            const nombre = metrica.grupo_global_nombre || metrica.nombre;
            const clave = metrica.grupo_global_id
                ? "grupo:" + metrica.grupo_global_id
                : "nombre:" + String(nombre || "").trim().toLocaleLowerCase();
            if (!globales.has(clave)) globales.set(clave, { nombre, metricas: [] });
            globales.get(clave).metricas.push(metrica);
        });
        [...globales.values()]
            .sort((a, b) => a.nombre.localeCompare(b.nombre, "es"))
            .forEach(grupo => {
                const valores = grupo.metricas.map(metrica =>
                    metrica.error || metrica.valor === null || metrica.valor === undefined
                        ? null
                        : Number(metrica.valor));
                const completo = valores.every(valor => valor !== null && Number.isFinite(valor));
                agregarResultadoProyecto(lista, grupo.nombre, "Global · suma del grupo", {
                    valor: completo ? valores.reduce((total, valor) => total + valor, 0) : null,
                    error: completo ? null : "No se pudieron calcular todas las métricas de este grupo."
                });
            });
        tarjeta.append(encabezado, ejecuciones, lista);
        contenedor.append(tarjeta);
    });
}

function agregarResultadoProyecto(contenedor, nombre, tipo, metrica) {
    const fila = document.createElement("div");
    fila.className = "resumen-resultado-fila";
    const texto = document.createElement("div");
    texto.className = "resumen-resultado-identidad";
    const titulo = document.createElement("div");
    titulo.className = "resumen-resultado-nombre";
    titulo.textContent = nombre || "Métrica sin nombre";
    const subtitulo = document.createElement("div");
    subtitulo.className = "resumen-resultado-tipo";
    subtitulo.textContent = tipo;
    texto.append(titulo, subtitulo);
    const valor = document.createElement("strong");
    valor.className = "text-end";
    valor.textContent = metrica.error || metrica.valor === null || metrica.valor === undefined
        ? "No disponible"
        : formatoNumero(metrica.valor);
    fila.append(texto, valor);
    if (metrica.error) {
        const error = document.createElement("p");
        error.className = "small text-warning mb-0 mt-1";
        error.textContent = metrica.error;
        fila.append(error);
    }
    contenedor.append(fila);
}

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
        const nombre = metrica.grupo_global_nombre || metrica.nombre || "Grupo Global";
        const clave = metrica.grupo_global_id
            ? "grupo:" + metrica.grupo_global_id
            : "nombre:" + String(nombre).trim().toLocaleLowerCase();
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
            .map(proyecto => ({ nombre: proyecto.nombre, valor: proyecto.valores.reduce((a, b) => a + b, 0) }))
            .sort((a, b) => b.valor - a.valor)
    })).filter(grupo => grupo.proyectos.length)
        .sort((a, b) => posicion(a.categoria) - posicion(b.categoria) || a.nombre.localeCompare(b.nombre, "es"));

    if (!graficas.length) {
        pista.append(crear("p", "vacio", "No hay métricas Globales disponibles para graficar."));
        return;
    }
    graficas.forEach(grupo => {
        const visibles = grupo.proyectos.slice(0, MAXIMO_BARRAS);
        const tope = topeEscala(Math.max(...visibles.map(proyecto => Math.abs(proyecto.valor))));
        const grafica = crear("article", "grafica");
        const titulo = crear("h3", "", grupo.nombre + (grupo.proyectos.length > visibles.length
            ? " · " + visibles.length + " de " + grupo.proyectos.length : ""));
        titulo.title = grupo.nombre;
        const filas = crear("ol", "grafica-filas");
        visibles.forEach(proyecto => {
            const fila = crear("li", "grafica-fila");
            fila.title = proyecto.nombre + ": " + formatoCategoria(grupo.categoria, proyecto.valor);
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

function claveMes(mes) {
    const anio = mes instanceof Date ? mes.getFullYear() : mes.anio;
    const numero = mes instanceof Date ? mes.getMonth() + 1 : mes.mes;
    return anio + "-" + String(numero).padStart(2, "0");
}

function etiquetaMes(mes) {
    return new Date(mes.anio, mes.mes - 1, 1).toLocaleDateString("es-CO", { month: "long", year: "numeric" });
}

function pintarHorasAhorradasAcumuladas(datos) {
    const contenedor = document.getElementById("graficaHorasAhorradasAcumuladas");
    const control = document.getElementById("controlHorasAcumuladasMes");
    control.replaceChildren();
    const meses = datos && datos.disponible && Array.isArray(datos.meses) ? datos.meses : [];
    if (!meses.length) {
        const motivo = datos?.cargando ? "Cargando datos…" : datos?.motivo || "Sin datos disponibles.";
        contenedor.replaceChildren(crear("div", "heroe-caja-valor", "—"), crear("div", "nota", motivo));
        return;
    }

    const claves = meses.map(claveMes);
    if (!claves.includes(mesSeleccionadoHorasAcumuladas)) {
        const claveActual = claveMes(new Date());
        mesSeleccionadoHorasAcumuladas = claves.includes(claveActual) ? claveActual : claves[claves.length - 1];
    }
    const select = crear("select", "form-select form-select-sm");
    select.setAttribute("aria-label", "Mes a consultar");
    [...meses].reverse().forEach(mes => {
        const opcion = crear("option", "", etiquetaMes(mes));
        opcion.value = claveMes(mes);
        opcion.selected = opcion.value === mesSeleccionadoHorasAcumuladas;
        select.append(opcion);
    });
    control.append(select);

    const pintarMes = () => {
        const mes = meses.find(m => claveMes(m) === mesSeleccionadoHorasAcumuladas);
        contenedor.replaceChildren(
            crear("div", "heroe-caja-valor", formatoNumero(mes.acumulado) + " h"),
            crear("div", "nota", "Horas del mes: " + formatoNumero(mes.horas) + " h")
        );
    };
    select.addEventListener("change", () => {
        mesSeleccionadoHorasAcumuladas = select.value;
        pintarMes();
    });
    pintarMes();
}

function actualizarIndicadores(metricas, proyectosPrisma, horasAcumuladas) {
    document.getElementById("avisoSinMetricas").hidden = metricas.length > 0;
    const totales = { ahorro: 0, horas: 0, ejecuciones: 0, playbooks: 0 };
    const encontrados = { ahorro: 0, horas: 0, ejecuciones: 0, playbooks: 0 };
    const sinValor = { ahorro: 0, horas: 0, ejecuciones: 0, playbooks: 0 };
    // Cada métrica se muestra solo en el nivel al que se asignó, para no repetir datos entre vistas
    const delNivel = nivel => metricas.filter(metrica => Number(metrica.capa || 1) === nivel);
    const metricasPorEjecucion = delNivel(1);
    const metricasPorIniciativa = delNivel(2);
    const metricasGlobales = delNivel(3);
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

    const mostrarTotal = (id, notaId, clave, formato) => {
        document.getElementById(id).textContent = encontrados[clave] ? formato(totales[clave]) : "—";
        document.getElementById(notaId).textContent = encontrados[clave]
            ? encontrados[clave] + (encontrados[clave] === 1 ? " resultado Global" : " resultados Globales") +
                (sinValor[clave] ? " · " + sinValor[clave] + " sin dato" : "")
            : "Sin resultado Global";
    };

    mostrarTotal("kpiAhorro", "notaAhorro", "ahorro", valor => "US$ " + formatoNumero(valor));
    mostrarTotal("kpiHoras", "notaHoras", "horas", formatoNumero);
    mostrarTotal("kpiEjecuciones", "notaEjecuciones", "ejecuciones", formatoNumero);
    mostrarTotal("kpiPlaybooks", "notaPlaybooks", "playbooks", formatoNumero);
    document.getElementById("kpiProyectos").textContent = formatoNumero(proyectosPrisma);
    document.getElementById("kpiMetricas").textContent = formatoNumero(metricas.length);
    const sinDato = metricas.filter(metrica => valorDe(metrica) === null).length;
    document.getElementById("notaMetricas").textContent = sinDato ? sinDato + " sin dato" : "En los 3 niveles de ahorro";

    pintarResultadosPorProyecto(metricasPorEjecucion, "resultadosPorEjecucion");
    pintarResultadosPorProyecto(metricasPorIniciativa);
    pintarTotalesGlobales(globales, metricasGlobales.filter(metrica => metrica.tipo_resultado !== "global"));
    pintarTablaProyectos(metricasGlobales);
    pintarGraficaGlobales(metricasGlobales);
    if (horasAcumuladas !== undefined) pintarHorasAhorradasAcumuladas(horasAcumuladas);
    actualizarCarruseles();
}

async function cargarResumenCompatible() {
    const opciones = { headers: { Authorization: "Bearer " + tokenInicio } };
    const [respuestaMetricas, respuestaProyectos] = await Promise.all([
        fetch(API_INICIO + "/calculos", opciones),
        fetch(API_INICIO + "/proyectos", opciones)
    ]);

    if (respuestaMetricas.status === 401 || respuestaMetricas.status === 403 ||
        respuestaProyectos.status === 401 || respuestaProyectos.status === 403) {
        sessionStorage.removeItem("token");
        sessionStorage.removeItem("usuario");
        window.location.replace("../auth/login.html");
        return false;
    }
    if (!respuestaMetricas.ok) {
        mostrarErrorInicio("No se pudieron cargar las métricas (error " + respuestaMetricas.status + ").");
        return false;
    }

    const [todasLasMetricas, listaProyectos] = await Promise.all([
        respuestaMetricas.json(),
        respuestaProyectos.ok ? respuestaProyectos.json() : Promise.resolve(null)
    ]);
    const paisesPorProyecto = new Map((listaProyectos || []).map(proyecto => [
        String(proyecto.id),
        proyecto.pais_nombre
    ]));
    const activas = todasLasMetricas.filter(m => m.estado === "activa");

    if (!activas.length) {
        actualizarIndicadores([], listaProyectos ? listaProyectos.length : null, null);
        guardarCacheResumen({
            metricas: [],
            proyectos_prisma: listaProyectos ? listaProyectos.length : null,
            horas_ahorradas_acumuladas: null
        });
        return true;
    }

    const resultados = await Promise.all(activas.map(async metrica => {
        try {
            const respuesta = await fetch(API_INICIO + "/calculos/previsualizar", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: "Bearer " + tokenInicio
                },
                body: JSON.stringify({
                    proyecto_id: metrica.proyecto_id,
                    ecuacion: metrica.ecuacion
                })
            });
            if (respuesta.status === 401) {
                sessionStorage.removeItem("token");
                sessionStorage.removeItem("usuario");
                window.location.replace("../auth/login.html");
                return null;
            }
            const resultado = await respuesta.json();
            return respuesta.ok
                ? {
                    ...metrica,
                    pais_nombre: metrica.pais_nombre || paisesPorProyecto.get(String(metrica.proyecto_id)),
                    tipo_resultado: metrica.tipo_resultado || "unica",
                    valor: resultado.resultado,
                    error: null
                }
                : {
                    ...metrica,
                    pais_nombre: metrica.pais_nombre || paisesPorProyecto.get(String(metrica.proyecto_id)),
                    tipo_resultado: metrica.tipo_resultado || "unica",
                    valor: null,
                    error: "No se pudo calcular con los datos actuales."
                };
        } catch (error) {
            console.error("No se pudo calcular la métrica " + metrica.nombre + ":", error);
            return {
                ...metrica,
                pais_nombre: metrica.pais_nombre || paisesPorProyecto.get(String(metrica.proyecto_id)),
                tipo_resultado: metrica.tipo_resultado || "unica",
                valor: null,
                error: "No se pudo conectar para calcular esta métrica."
            };
        }
    }));

    const metricasCalculadas = resultados.filter(Boolean);
    actualizarIndicadores(metricasCalculadas, listaProyectos ? listaProyectos.length : null, null);
    guardarCacheResumen({
        metricas: metricasCalculadas,
        proyectos_prisma: listaProyectos ? listaProyectos.length : null,
        horas_ahorradas_acumuladas: null
    });
    return true;
}

function guardarCacheResumen(datos) {
    try {
        sessionStorage.setItem(claveCacheResumen, JSON.stringify({
            version: 6,
            actualizado_en: Date.now(),
            datos
        }));
    } catch (error) {
        console.warn("No se pudo guardar la copia temporal del resumen:", error);
    }
}

function cargarCacheResumen() {
    try {
        const cache = JSON.parse(sessionStorage.getItem(claveCacheResumen) || "null");
        if (!cache || cache.version !== 6 || !cache.datos || !Array.isArray(cache.datos.metricas)) {
            sessionStorage.removeItem(claveCacheResumen);
            return false;
        }
        actualizarIndicadores(
            cache.datos.metricas,
            cache.datos.proyectos_prisma,
            cache.datos.horas_ahorradas_acumuladas || null
        );
        const hora = new Date(cache.actualizado_en).toLocaleTimeString("es-CO", {
            hour: "2-digit",
            minute: "2-digit"
        });
        actualizarEstadoResumen("Mostrando datos guardados · última actualización " + hora);
        return true;
    } catch (error) {
        console.warn("No se pudo leer la copia temporal del resumen:", error);
        sessionStorage.removeItem(claveCacheResumen);
        return false;
    }
}

async function cargarHorasAhorradasAcumuladas() {
    if (!tokenInicio) return;
    pintarHorasAhorradasAcumuladas({ cargando: true });
    try {
        const respuesta = await fetch(API_INICIO + "/dashboard/horas-ahorradas-acumuladas", {
            headers: { Authorization: "Bearer " + tokenInicio }
        });
        if (respuesta.status === 401 || respuesta.status === 403) {
            sessionStorage.removeItem("token");
            sessionStorage.removeItem("usuario");
            window.location.replace("../auth/login.html");
            return;
        }
        if (!respuesta.ok) {
            if (respuesta.status === 404) {
                const respaldo = await fetch(API_INICIO + "/dashboard/resumen", {
                    headers: { Authorization: "Bearer " + tokenInicio }
                });
                if (respaldo.ok) {
                    const datosRespaldo = await respaldo.json();
                    pintarHorasAhorradasAcumuladas(datosRespaldo.horas_ahorradas_acumuladas || null);
                    return;
                }
            }
            pintarHorasAhorradasAcumuladas({ disponible: false, motivo: "No se pudieron cargar las horas ahorradas." });
            return;
        }
        const datos = await respuesta.json();
        pintarHorasAhorradasAcumuladas(datos || null);
        try {
            const cache = JSON.parse(sessionStorage.getItem(claveCacheResumen) || "null");
            if (cache && cache.datos) {
                cache.datos.horas_ahorradas_acumuladas = datos || null;
                cache.actualizado_en = Date.now();
                sessionStorage.setItem(claveCacheResumen, JSON.stringify(cache));
            }
        } catch (error) {
            console.warn("No se pudo actualizar el cache de horas ahorradas:", error);
        }
    } catch (error) {
        console.error("No se pudo cargar horas ahorradas acumuladas:", error);
        pintarHorasAhorradasAcumuladas({ disponible: false, motivo: "No se pudo conectar para cargar las horas ahorradas." });
    }
}

async function cargarResumen() {
    if (!tokenInicio || resumenCargando) return;
    resumenCargando = true;
    ultimaCarga = Date.now();
    const habiaCache = cargarCacheResumen();
    actualizarEstadoResumen(habiaCache ? "Actualizando datos…" : "Cargando indicadores…");
    try {
        // Sin límite de espera, una respuesta colgada bloquearía las actualizaciones siguientes
        const respuesta = await fetch(API_INICIO + "/dashboard/resumen", {
            headers: { Authorization: "Bearer " + tokenInicio },
            signal: AbortSignal.timeout(60000)
        });
        if (respuesta.status === 401 || respuesta.status === 403) {
            sessionStorage.removeItem("token");
            sessionStorage.removeItem("usuario");
            window.location.replace("../auth/login.html");
            return;
        }
        if (respuesta.status === 404) {
            const actualizado = await cargarResumenCompatible();
            actualizarEstadoResumen(actualizado
                ? "Actualizado " + new Date().toLocaleTimeString("es-CO", {
                    hour: "2-digit",
                    minute: "2-digit"
                }) + " · cada 15 min"
                : habiaCache ? "No se pudo actualizar; se conservan los últimos datos cargados." : "");
            return;
        }
        if (!respuesta.ok) {
            if (!habiaCache) {
                pintarHorasAhorradasAcumuladas(null);
                mostrarErrorInicio("No se pudieron cargar los resultados (error " + respuesta.status + ").");
            }
            actualizarEstadoResumen(habiaCache ? "No se pudo actualizar; se conservan los últimos datos cargados." : "");
            return;
        }

        const datos = await respuesta.json();
        const horasAcumuladasRespuesta = datos.horas_ahorradas_acumuladas || null;
        actualizarIndicadores(datos.metricas, datos.proyectos_prisma, horasAcumuladasRespuesta || undefined);
        guardarCacheResumen({
            metricas: datos.metricas,
            proyectos_prisma: datos.proyectos_prisma,
            horas_ahorradas_acumuladas: horasAcumuladasRespuesta
        });
        if (!horasAcumuladasRespuesta) {
            cargarHorasAhorradasAcumuladas().catch(error => {
                console.error("No se pudo iniciar la carga de horas ahorradas:", error);
                pintarHorasAhorradasAcumuladas({ disponible: false, motivo: "No se pudieron cargar las horas ahorradas." });
            });
        }
        actualizarEstadoResumen("Actualizado " + new Date().toLocaleTimeString("es-CO", {
            hour: "2-digit",
            minute: "2-digit"
        }) + " · cada 15 min");

        if (!datos.metricas.length) return;

    } catch (error) {
        console.error("No se pudo cargar el resumen:", error);
        if (!habiaCache) {
            pintarHorasAhorradasAcumuladas(null);
            mostrarErrorInicio("No se pudo conectar con el servidor. Verifica que el backend esté iniciado.");
        }
        actualizarEstadoResumen(habiaCache ? "Sin conexión; se conservan los últimos datos cargados." : "");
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

cargarResumen();
// Cada 15 minutos por reloj: si el equipo estuvo suspendido, se actualiza en cuanto vuelve
window.setInterval(() => {
    if (Date.now() - ultimaCarga >= INTERVALO_ACTUALIZACION_RESUMEN) cargarResumen();
}, 5000);
