// Página de tipos de cambio (1 US$ = X en cada moneda). Los valores salen de la API de tipos de cambio:
// el servidor los guarda al comenzar cada mes (quedan fijos todo el mes) y todos los usuarios los ven.
// Escribirlos a mano solo aparece si el servidor lo habilita (TIPOS_CAMBIO_MANUAL=true).
const API_TASAS = window.MIDAS_API || "http://localhost:3000";
const tokenTasas = sessionStorage.getItem("token");
const usuarioTasas = JSON.parse(sessionStorage.getItem("usuario") || "{}");
const puedeEditar = puedeMidas("tipos_cambio.editar");
const idioma = Object.hasOwn(IDIOMAS_RESUMEN, localStorage.getItem("midas.idioma")) ? localStorage.getItem("midas.idioma") : "es";
const monedaElegida = localStorage.getItem("midas.moneda") || "USD";
let tipos = null;

if (!tokenTasas) window.location.replace("../auth/login.html");

function t(clave, datos = {}) {
    const texto = TEXTOS_RESUMEN[idioma][clave] ?? TEXTOS_RESUMEN.es[clave] ?? clave;
    return texto.replace(/\{(\w+)\}/g, (_, nombre) => datos[nombre] ?? "");
}
const locale = () => IDIOMAS_RESUMEN[idioma].locale;

function crear(etiqueta, clase, texto) {
    const elemento = document.createElement(etiqueta);
    if (clase) elemento.className = clase;
    if (texto !== undefined) elemento.textContent = texto;
    return elemento;
}

function avisar(texto, tipo) {
    const aviso = document.getElementById("avisoTasas");
    aviso.textContent = texto;
    aviso.classList.toggle("text-warning", tipo === "error");
    aviso.classList.toggle("text-success", tipo === "ok");
}

// "1 de diciembre" (con el año si no es el actual) a partir de AAAA-MM
function primeroDeMes(mes, desfase = 0) {
    const [anio, numero] = mes.split("-").map(Number);
    const fecha = new Date(anio, numero - 1 + desfase, 1);
    const opciones = { day: "numeric", month: "long" };
    if (fecha.getFullYear() !== new Date().getFullYear()) opciones.year = "numeric";
    return fecha.toLocaleDateString(locale(), opciones);
}

function textoActualizado(detalle) {
    if (!detalle) return "—";
    if (detalle.fuente === "api" && detalle.mes_tasa) {
        // El valor se fija el 1 de su mes y vale todo ese mes; el siguiente 1 se vuelve a leer
        return t("valorVigencia", { desde: primeroDeMes(detalle.mes_tasa), hasta: primeroDeMes(detalle.mes_tasa, 1) });
    }
    if (detalle.fuente === "api") {
        return t("valorAutomatico", { fecha: new Date(detalle.guardado_en).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" }) });
    }
    if (!detalle.actualizado_por) return t("valorInicial");
    return new Date(detalle.actualizado_en).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" }) + " · " +
        t("porUsuario", { nombre: detalle.actualizado_por });
}

function pintar() {
    const cuerpo = document.getElementById("tablaTasas");
    if (!tipos) {
        const fila = crear("tr");
        const celda = crear("td", "nota", t("tasaNoDisponible"));
        celda.colSpan = 4;
        fila.append(celda);
        cuerpo.replaceChildren(fila);
        return;
    }
    const nombresMoneda = new Intl.DisplayNames([locale()], { type: "currency" });
    const nombresPais = new Intl.DisplayNames([locale()], { type: "region" });
    cuerpo.replaceChildren(...MONEDAS_RESUMEN.map(({ codigo, paises }) => {
        const detalle = (tipos.detalle || []).find(d => d.moneda === codigo);
        const fila = crear("tr", codigo === monedaElegida ? "moneda-actual" : "");
        const nombre = crear("th", "", codigo);
        nombre.scope = "row";
        nombre.append(crear("small", "", nombresMoneda.of(codigo)));
        const tasa = crear("td");
        if (codigo === "USD") {
            tasa.append(crear("span", "tasas-base", "1 · " + t("monedaBase")));
        } else if (puedeEditar && tipos.manual_habilitado) {
            const formulario = crear("form", "moneda-editar");
            const campo = crear("input", "form-control form-control-sm");
            campo.type = "number";
            campo.step = "any";
            campo.min = "0";
            campo.required = true;
            campo.value = detalle ? detalle.tasa : "";
            campo.setAttribute("aria-label", "1 US$ = " + codigo);
            const guardar = crear("button", "btn btn-sm boton-barra", t("guardar"));
            guardar.type = "submit";
            formulario.append(campo, crear("span", "tasas-codigo", codigo), guardar);
            formulario.addEventListener("submit", evento => {
                evento.preventDefault();
                guardarTasa(codigo, campo.value, guardar);
            });
            tasa.append(formulario);
        } else {
            tasa.textContent = detalle ? Number(detalle.tasa).toLocaleString(locale(), { maximumFractionDigits: 6 }) + " " + codigo : "—";
        }
        fila.append(nombre, crear("td", "", paises.map(pais => nombresPais.of(pais)).join(", ")), tasa,
            crear("td", "nota", codigo === "USD" && detalle?.fuente !== "api" ? "—" : textoActualizado(detalle)));
        return fila;
    }));
}

async function guardarTasa(codigo, valor, boton) {
    if (!(Number(valor) > 0)) {
        avisar(t("tasaInvalida"), "error");
        return;
    }
    boton.disabled = true;
    try {
        const respuesta = await fetch(API_TASAS + "/tipos-cambio/" + codigo, {
            method: "PUT",
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + tokenTasas },
            body: JSON.stringify({ tasa: Number(valor) })
        });
        const datos = await respuesta.json().catch(() => ({}));
        if (!respuesta.ok) {
            avisar(t("errorTasa", { mensaje: datos.mensaje || respuesta.status }), "error");
            return;
        }
        tipos = datos;
        pintar();
        avisar(t("tasaGuardada", { moneda: codigo }), "ok");
    } catch (error) {
        avisar(t("errorTasa", { mensaje: error.message }), "error");
    } finally {
        boton.disabled = false;
    }
}

async function cargar() {
    try {
        const respuesta = await fetch(API_TASAS + "/tipos-cambio", { headers: { Authorization: "Bearer " + tokenTasas } });
        if (!respuesta.ok) throw new Error("HTTP " + respuesta.status);
        tipos = await respuesta.json();
    } catch (error) {
        console.warn("No se pudieron cargar los tipos de cambio:", error);
    }
    pintar();
}

// ---------- Historial: el valor de cada mes y cuánto cambió frente al mes anterior ----------
const anioActual = new Date().getFullYear();
const mesActualClave = new Date().toISOString().slice(0, 7);
const monedasHistorial = MONEDAS_RESUMEN.filter(m => m.codigo !== "USD");
const historiales = new Map(); // año -> meses

async function cargarHistorial(anio) {
    if (historiales.has(anio)) return historiales.get(anio);
    try {
        const respuesta = await fetch(API_TASAS + "/tipos-cambio/historial?anio=" + anio, { headers: { Authorization: "Bearer " + tokenTasas } });
        if (!respuesta.ok) throw new Error("HTTP " + respuesta.status);
        const meses = (await respuesta.json()).meses || [];
        historiales.set(anio, meses);
        return meses;
    } catch (error) {
        console.warn("No se pudo cargar el historial de tipos de cambio:", error);
        return [];
    }
}

const cambioTexto = (tasa, antes) => {
    if (!antes) return null;
    const cambio = (tasa - antes) / antes * 100;
    const sube = cambio > 0.005, baja = cambio < -0.005;
    return { clase: sube ? "tasa-sube" : baja ? "tasa-baja" : "",
        texto: (sube ? "▲ " : baja ? "▼ " : "= ") + Math.abs(cambio).toLocaleString(locale(), { maximumFractionDigits: 2 }) + " %" };
};

// Minigráfica del año de una moneda: línea con área y el último punto marcado
function minigrafica(valores, ancho = 140, alto = 40) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 " + ancho + " " + alto);
    svg.setAttribute("class", "hist-grafica");
    svg.setAttribute("aria-hidden", "true");
    const minimo = Math.min(...valores), maximo = Math.max(...valores);
    const rango = maximo - minimo || 1;
    const margen = 5;
    const puntos = valores.map((v, i) => [
        valores.length === 1 ? ancho / 2 : margen + i * (ancho - margen * 2) / (valores.length - 1),
        alto - margen - (v - minimo) / rango * (alto - margen * 2)
    ]);
    const nodo = (nombre, atributos) => {
        const e = document.createElementNS(NS, nombre);
        Object.entries(atributos).forEach(([k, v]) => e.setAttribute(k, v));
        return e;
    };
    if (puntos.length > 1) {
        const linea = puntos.map(([x, y]) => x.toFixed(1) + "," + y.toFixed(1)).join(" ");
        svg.append(nodo("polygon", { class: "hist-area", points: margen + "," + alto + " " + linea + " " + (ancho - margen) + "," + alto }),
            nodo("polyline", { class: "hist-linea", points: linea }));
    } else {
        svg.append(nodo("line", { class: "hist-linea hist-linea-suave", x1: margen, x2: ancho - margen, y1: alto / 2, y2: alto / 2 }));
    }
    const [x, y] = puntos[puntos.length - 1];
    svg.append(nodo("circle", { class: "hist-punto", cx: x.toFixed(1), cy: y.toFixed(1), r: 3 }));
    return svg;
}

const numeroTasa = v => v.toLocaleString(locale(), v >= 100
    ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 4 });
const mayuscula = texto => texto.charAt(0).toLocaleUpperCase(locale()) + texto.slice(1);
const claveAnterior = mes => {
    const [a, m] = mes.split("-").map(Number);
    return m === 1 ? (a - 1) + "-12" : a + "-" + String(m - 1).padStart(2, "0");
};

// Etiqueta de cambio: "▲ 1,2 %" en verde, "▼" en rojo; sin mes anterior lo dice
function etiquetaCambio(tasa, antes) {
    const cambio = tasa === null ? null : cambioTexto(tasa, antes);
    return cambio ? crear("span", "hist-cambio " + cambio.clase, cambio.texto) : crear("span", "hist-cambio hist-cambio-vacio", t("histSinAnterior"));
}

async function pintarHistorial() {
    const anio = Number(document.getElementById("anioHistorial").value);
    const elegida = document.getElementById("monedaHistorial").value; // "" = todas
    const [meses, anteriores] = await Promise.all([cargarHistorial(anio), cargarHistorial(anio - 1)]);
    const contenedor = document.getElementById("contenidoHistorial");
    if (!meses.length) {
        contenedor.replaceChildren(crear("p", "vacio", t("historialVacio")));
        return;
    }
    const orden = [...meses].sort((a, b) => a.mes.localeCompare(b.mes)); // del más antiguo al más reciente
    const porMes = new Map([...anteriores, ...meses].map(m => [m.mes, m]));
    const tasaDe = (mes, codigo) => mes && mes.tasas[codigo] !== undefined ? Number(mes.tasas[codigo]) : null;
    const nombres = new Intl.DisplayNames([locale()], { type: "currency" });
    const mesLargo = clave => {
        const [a, m] = clave.split("-").map(Number);
        return mayuscula(new Date(Date.UTC(a, m - 1, 1)).toLocaleDateString(locale(), { month: "long", year: "numeric", timeZone: "UTC" }));
    };

    if (!elegida) {
        // Una tarjeta por moneda: valor actual, cambio frente al mes anterior y su recorrido en el año
        const ultimo = orden[orden.length - 1];
        const tarjetas = monedasHistorial.map(({ codigo }) => {
            const serie = orden.map(m => tasaDe(m, codigo)).filter(v => v !== null);
            const tarjeta = crear("button", "hist-tarjeta");
            tarjeta.type = "button";
            tarjeta.setAttribute("aria-label", t("histVerMoneda", { moneda: codigo }));
            const cabeza = crear("div", "hist-tarjeta-cabeza");
            const titulo = crear("div");
            titulo.append(crear("strong", "hist-codigo", codigo), crear("span", "hist-nombre", mayuscula(nombres.of(codigo))));
            cabeza.append(titulo, etiquetaCambio(tasaDe(ultimo, codigo), tasaDe(porMes.get(claveAnterior(ultimo.mes)), codigo)));
            const valor = crear("div", "hist-valor", serie.length ? numeroTasa(serie[serie.length - 1]) : "—");
            const pie = crear("div", "hist-tarjeta-pie");
            pie.append(crear("span", "", "1 US$ = " + codigo), crear("span", "", mesLargo(ultimo.mes)));
            tarjeta.append(cabeza, valor, serie.length ? minigrafica(serie) : crear("span"), pie);
            tarjeta.addEventListener("click", () => {
                document.getElementById("monedaHistorial").value = codigo;
                pintarHistorial();
            });
            return tarjeta;
        });
        const cuadricula = crear("div", "hist-monedas");
        cuadricula.append(...tarjetas);
        contenedor.replaceChildren(cuadricula);
        return;
    }

    // Una moneda: resumen grande y una tarjeta por mes
    const serie = orden.map(m => tasaDe(m, elegida)).filter(v => v !== null);
    const ultimo = orden[orden.length - 1];
    const resumen = crear("section", "hist-resumen");
    const izquierda = crear("div", "hist-resumen-datos");
    izquierda.append(crear("span", "hist-resumen-etiqueta", mayuscula(nombres.of(elegida)) + " · " + t("histValorActual")),
        crear("strong", "hist-resumen-valor", serie.length ? numeroTasa(serie[serie.length - 1]) + " " + elegida : "—"),
        etiquetaCambio(tasaDe(ultimo, elegida), tasaDe(porMes.get(claveAnterior(ultimo.mes)), elegida)),
        crear("span", "hist-resumen-nota", t("histResumenNota", { n: serie.length, anio })));
    const derecha = crear("div", "hist-resumen-grafica");
    if (serie.length) derecha.append(minigrafica(serie, 360, 90));
    resumen.append(izquierda, derecha);

    const fechaCorta = d => d.toLocaleDateString(locale(), { day: "numeric", month: "short", timeZone: "UTC" });
    const tarjetas = [...orden].reverse().map(mes => {
        const [a, m] = mes.mes.split("-").map(Number);
        const primero = new Date(Date.UTC(a, m - 1, 1)), ultimoDia = new Date(Date.UTC(a, m, 0));
        const actual = mes.mes === mesActualClave;
        const tasa = tasaDe(mes, elegida), antes = tasaDe(porMes.get(claveAnterior(mes.mes)), elegida);
        const tarjeta = crear("article", "hist-mes" + (actual ? " hist-mes-actual" : ""));
        const cabeza = crear("div", "hist-tarjeta-cabeza");
        cabeza.append(crear("strong", "hist-mes-nombre", mesLargo(mes.mes)), actual ? crear("span", "hist-insignia", t("histEnCurso")) : crear("span"));
        const diferencia = tasa !== null && antes ? (tasa - antes > 0 ? "+" : "") + numeroTasa(tasa - antes) : null;
        const pie = crear("div", "hist-tarjeta-pie");
        pie.append(crear("span", "", fechaCorta(primero) + " – " + fechaCorta(ultimoDia)), crear("span", "", diferencia ? t("histDiferencia", { valor: diferencia }) : ""));
        tarjeta.append(cabeza, crear("div", "hist-valor", tasa === null ? "—" : numeroTasa(tasa)), etiquetaCambio(tasa, antes), pie);
        return tarjeta;
    });
    const cuadricula = crear("div", "hist-meses");
    cuadricula.append(...tarjetas);
    // Volver a la vista de todas las monedas
    const volver = crear("button", "btn boton-barra hist-volver");
    volver.type = "button";
    const flecha = crear("i", "bi bi-arrow-left");
    flecha.setAttribute("aria-hidden", "true");
    volver.append(flecha, crear("span", "", t("histTodasMonedas")));
    volver.addEventListener("click", () => {
        document.getElementById("monedaHistorial").value = "";
        pintarHistorial();
    });
    contenedor.replaceChildren(volver, resumen, crear("h2", "hist-titulo", t("histPorMes")), cuadricula);
}

const selectorAnio = document.getElementById("anioHistorial");
for (let a = anioActual; a >= anioActual - 3; a--) selectorAnio.append(new Option(String(a), String(a)));
selectorAnio.addEventListener("change", pintarHistorial);
const selectorMoneda = document.getElementById("monedaHistorial");
selectorMoneda.append(new Option(t("todasMonedas"), ""));
monedasHistorial.forEach(m => selectorMoneda.append(new Option(m.codigo, m.codigo)));
// Por defecto, la moneda que se está usando en el Resumen (si no es el dólar)
selectorMoneda.value = monedaElegida !== "USD" && monedasHistorial.some(m => m.codigo === monedaElegida) ? monedaElegida : "";
selectorMoneda.addEventListener("change", pintarHistorial);

// Pestañas de la barra izquierda: tipos de cambio actuales o historial
function mostrarVista() {
    const historial = window.location.hash === "#historial";
    document.getElementById("vistaTasas").hidden = historial;
    document.getElementById("vistaHistorial").hidden = !historial;
    document.getElementById("tabTasas").setAttribute("aria-current", historial ? "false" : "page");
    document.getElementById("tabHistorial").setAttribute("aria-current", historial ? "page" : "false");
    document.getElementById("filtrosHistorial").hidden = !historial;
    document.getElementById("tituloPagina").textContent = t(historial ? "navHistorial" : "navMonedas");
    document.getElementById("subPagina").textContent = t(historial ? "subHistorial" : "subTasas");
    if (historial) pintarHistorial();
}
window.addEventListener("hashchange", mostrarVista);

document.documentElement.lang = idioma;
document.title = "MIDAS · " + t("navMonedas");
document.querySelectorAll("[data-i18n]").forEach(el => { el.textContent = t(el.dataset.i18n); });
document.querySelectorAll("[data-i18n-aria]").forEach(el => el.setAttribute("aria-label", t(el.dataset.i18nAria)));
avisar(t("ayudaMonedasApi"));
pintar();
mostrarVista();
if (tokenTasas) cargar();
