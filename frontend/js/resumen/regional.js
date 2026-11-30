// Tablero regional del Resumen. Independiente de las 3 capas (inicio.js).
(function () {
    const contenedor = document.getElementById("tableroRegional");
    if (!contenedor || !tokenInicio) return;

    const puedeRegistrar = ["admin_super", "admin"].includes(usuarioInicio.rol);
    const puedeAnular = usuarioInicio.rol === "admin_super";
    const TIPOS = {
        VALOR_HORA: ["Valor de la hora hombre (USD)", "pais"],
        AHORRO_REAL: ["Ahorro monetario (USD)", "proyecto"],
        COSTO_IMPLEMENTACION: ["Costo de implementación (USD)", "proyecto"],
        COSTO_MANTENIMIENTO: ["Costo de mantenimiento del mes (USD)", "proyecto"],
        EJECUCIONES_ASISTIDAS: ["Ejecuciones asistidas manualmente en el mes", "proyecto"]
    };
    const ESTADOS_PRISMA = { APROBADO: "Aprobadas", PENDIENTE: "Pendientes", OBSERVADO: "Observadas", RECHAZADO: "Rechazadas", SIN_VALIDACION: "Sin validación" };
    const DIMENSIONES = [["por_pais", "País"], ["por_cliente", "Cliente"], ["por_servicio", "Servicio (torre)"], ["por_automatizacion", "Automatización"]];
    const ORDENES = [["hh_reales", "Horas liberadas"], ["ahorro_real_usd", "Ahorro monetario"]];
    let dimension = "por_pais";
    let orden = "hh_reales";
    let datos = null;

    // Todo el texto entra con textContent: los nombres vienen de otros sistemas
    function el(etiqueta, clase, texto) {
        const n = document.createElement(etiqueta);
        if (clase) n.className = clase;
        if (texto !== undefined) n.textContent = texto;
        return n;
    }
    const numero = (v, d = 1) => v === null || v === undefined ? "—" : Number(v).toLocaleString("es-CO", { maximumFractionDigits: d });
    const usd = v => v === null || v === undefined ? "—" : (v < 0 ? "-" : "") + "US$ " + numero(Math.abs(v), 0);

    async function pedir(ruta, opciones = {}) {
        const r = await fetch(API_INICIO + ruta, {
            ...opciones, headers: { "Content-Type": "application/json", Authorization: "Bearer " + tokenInicio }
        });
        const cuerpo = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(cuerpo.mensaje || "Error " + r.status);
        return cuerpo;
    }

    function tarjeta(titulo, valor, nota, icono, clase = "") {
        const col = el("div", "col-12 col-sm-6 col-xl-3");
        const art = el("article", "card kpi-card h-100 " + clase);
        const cuerpo = el("div", "card-body d-flex align-items-start justify-content-between gap-2");
        const texto = el("div");
        texto.append(el("div", "small text-body-secondary mb-2", titulo), el("div", "fs-3 fw-bold", valor),
            el("div", "small text-body-secondary mt-2", nota));
        const i = el("i", "bi " + icono + " kpi-icon text-info");
        i.setAttribute("aria-hidden", "true");
        cuerpo.append(texto, i);
        art.append(cuerpo);
        col.append(art);
        return col;
    }

    function bloque(pregunta, ...hijos) {
        const s = el("section", "mb-4");
        s.append(el("h3", "h6 fw-bold mb-2", pregunta), ...hijos);
        return s;
    }

    function fila(...tarjetas) {
        const f = el("div", "row g-3");
        f.append(...tarjetas);
        return f;
    }

    function tabla(titulo, encabezados, filas) {
        const caja = el("div", "table-responsive");
        const t = el("table", "table table-sm align-middle mb-0");
        t.setAttribute("aria-label", titulo);
        const trh = el("tr");
        encabezados.forEach((h, i) => {
            const th = el("th", "small " + (i ? "text-end" : ""), h);
            th.scope = "col";
            trh.append(th);
        });
        const thead = el("thead"), tbody = el("tbody");
        thead.append(trh);
        filas.forEach(celdas => {
            const tr = el("tr");
            celdas.forEach((c, i) => {
                const td = el(i ? "td" : "th", i ? "text-end" : "fw-normal");
                if (!i) td.scope = "row";
                td.append(c instanceof Node ? c : document.createTextNode(c));
                tr.append(td);
            });
            tbody.append(tr);
        });
        if (!filas.length) {
            const tr = el("tr"), td = el("td", "text-body-secondary", "Todavía no hay datos.");
            td.colSpan = encabezados.length;
            tr.append(td);
            tbody.append(tr);
        }
        t.append(thead, tbody);
        caja.append(t);
        return caja;
    }

    // Barra de magnitud de un solo color; el número siempre va escrito
    function barra(valor, maximo, texto) {
        const caja = el("div", "regional-barra");
        caja.title = texto;
        const pista = el("div", "regional-barra-pista"), relleno = el("div", "regional-barra-relleno");
        relleno.style.width = valor > 0 && maximo > 0 ? Math.max(1, valor / maximo * 100) + "%" : "0";
        pista.append(relleno);
        caja.append(el("span", "", texto), pista);
        return caja;
    }

    function pintarRanking() {
        const caja = el("div");
        const botones = el("div", "btn-group btn-group-sm mb-2 flex-wrap");
        botones.setAttribute("role", "group");
        botones.setAttribute("aria-label", "Comparar por");
        DIMENSIONES.forEach(([clave, nombre]) => {
            const b = el("button", "btn " + (clave === dimension ? "btn-info" : "btn-outline-info"), nombre);
            b.type = "button";
            b.setAttribute("aria-pressed", String(clave === dimension));
            b.addEventListener("click", () => { dimension = clave; pintar(); });
            botones.append(b);
        });
        const ordenes = el("div", "btn-group btn-group-sm mb-2 ms-sm-2 flex-wrap");
        ordenes.setAttribute("role", "group");
        ordenes.setAttribute("aria-label", "Ordenar por");
        ORDENES.forEach(([clave, nombre]) => {
            const b = el("button", "btn " + (clave === orden ? "btn-secondary" : "btn-outline-secondary"), "Ordenar: " + nombre);
            b.type = "button";
            b.setAttribute("aria-pressed", String(clave === orden));
            b.addEventListener("click", () => { orden = clave; pintar(); });
            ordenes.append(b);
        });
        const lista = [...datos[dimension]].sort((a, b) => (b[orden] ?? -1) - (a[orden] ?? -1) || a.nombre.localeCompare(b.nombre, "es"));
        const maximo = Math.max(0, ...lista.map(g => g.ahorro_real_usd || 0));
        const maximoHh = Math.max(0, ...lista.map(g => g.hh_reales || 0));
        const sinInformar = { por_cliente: ["cliente", datos.cobertura.con_cliente], por_servicio: ["torre", datos.cobertura.con_servicio] }[dimension];
        const aviso = el("p", "small text-body-secondary mb-2");
        if (sinInformar && sinInformar[1] < datos.cobertura.proyectos) {
            aviso.textContent = datos.fuente === "api"
                ? "La API de PRISMA informa " + sinInformar[0] + " en " + sinInformar[1] + " de " + datos.cobertura.proyectos + " proyectos."
                : "Pendiente de verificar en la API de PRISMA, que todavía no ha entregado iniciativas.";
        }
        caja.append(botones, ordenes, aviso, tabla("Impacto por " + dimension, [DIMENSIONES.find(d => d[0] === dimension)[1], "Horas liberadas", "Ahorro monetario", "Proyectos"],
            lista.map(g => [g.nombre, barra(g.hh_reales, maximoHh, g.hh_reales === null ? "—" : numero(g.hh_reales) + " h"),
                barra(g.ahorro_real_usd, maximo, usd(g.ahorro_real_usd)), numero(g.proyectos, 0)])));
        return caja;
    }

    function estado(icono, texto) {
        const s = el("span");
        const i = el("i", "bi " + icono + " me-1");
        i.setAttribute("aria-hidden", "true");
        s.append(i, document.createTextNode(texto));
        return s;
    }

    const estadoDe = (valor, icono, texto) => valor === null ? estado("bi-dash", "Sin datos") : estado(icono, texto);

    function pintar() {
        const t = datos.total, c = datos.cobertura, v = datos.validacion;
        const de = n => n + " de " + c.proyectos + " proyectos";
        const asistidas = t.asistidas === null ? "Falta registrarlas en MIDAS" : "Registradas en " + de(c.con_asistidas);
        const ejecucionesNota = datos.ejecuciones_desde ? "Leídas de PRISMA desde " + datos.ejecuciones_desde : "Aún sin leer de PRISMA";
        const partes = [];
        const api = datos.origen.api;
        if (datos.fuente !== "api") {
            partes.push("La lectura de la API de PRISMA está apagada. Los " + c.proyectos + " proyectos de abajo son de la copia local, no son datos sincronizados.");
        } else if (api.visibles === null) {
            partes.push("La API de PRISMA (" + (api.ambiente || "sin URL") + ") todavía no se ha leído con éxito" + (api.ultimo_error ? ": " + api.ultimo_error : "") + ".");
        } else if (api.visibles === 0) {
            partes.push("La API de PRISMA (" + api.ambiente + ") devolvió 0 iniciativas visibles.");
        }
        if (c.hh_sin_tarifa > 0) partes.push(numero(c.hh_sin_tarifa) + " horas no están valorizadas porque su país no tiene valor hora registrado.");
        if (c.mediciones_omitidas > 0) partes.push(c.mediciones_omitidas + " medición(es) no se suman porque se cruzan con otra del mismo proyecto.");

        const nodos = [];
        if (partes.length) nodos.push(el("div", "alert alert-warning py-2 small", partes.join(" ")));
        nodos.push(
            bloque("¿Cuánto beneficio económico han generado las automatizaciones? ¿Cuánto es ahorro real (monetario) y cuánto horas liberadas?", fila(
                tarjeta("Ahorro monetario", usd(t.ahorro_real_usd), t.ahorro_real_usd === null ? "Falta registrarlo en MIDAS" : "Registrado en " + de(c.con_ahorro_real), "bi-piggy-bank"),
                tarjeta("Valor de referencia de las horas", usd(t.hh_valorizadas_usd), "HH reales × valor hora. No se suma al ahorro", "bi-cash-stack"),
                tarjeta("Horas liberadas", t.hh_reales === null ? "—" : numero(t.hh_reales) + " h", "HH reales medidas en " + de(c.con_hh), "bi-clock-history", "kpi-green")),
                el("p", "small text-body-secondary mt-2 mb-0", "El ahorro monetario y las horas se muestran por separado: está pendiente confirmar si el ahorro ya incluye el valor de las horas.")),
            bloque("¿Qué país, cliente, servicio o automatización genera más impacto?", pintarRanking()),
            bloque("¿Cuánto costó implementar y mantener cada iniciativa?", fila(
                tarjeta("Implementación", usd(t.costo_implementacion_usd), "Con algún costo: " + de(c.con_costo), "bi-tools"),
                tarjeta("Mantenimiento", usd(t.costo_mantenimiento_usd), "Suma de los meses registrados", "bi-wrench-adjustable")),
            el("div", "mt-2"), tabla("Costos por iniciativa", ["Iniciativa", "Implementación", "Mantenimiento"],
                datos.por_automatizacion.map(g => [g.nombre, usd(g.costo_implementacion_usd), usd(g.costo_mantenimiento_usd)]))),
            bloque("¿Cuántas ejecuciones fueron exitosas, fallidas o manualmente asistidas?", fila(
                tarjeta("Exitosas", numero(t.exitosas, 0), ejecucionesNota, "bi-check-circle", "kpi-green"),
                tarjeta("Fallidas", numero(t.fallidas, 0), ejecucionesNota, "bi-x-circle"),
                tarjeta("Parciales, canceladas o tiempo agotado", numero(t.otras, 0), ejecucionesNota, "bi-dash-circle"),
                tarjeta("Asistidas manualmente", numero(t.asistidas, 0), asistidas, "bi-person-gear", "kpi-purple"))),
            bloque("¿El ahorro está validado por Finanzas/Operaciones o solamente estimado?", tabla("Validación del ahorro", ["Dato", "Valor", "Estado"], [
                ["Ahorro monetario validado por Finanzas", usd(v.ahorro_finanzas_usd), estadoDe(v.ahorro_finanzas_usd, "bi-check-circle", "Validado")],
                ["Ahorro monetario validado por Operaciones", usd(v.ahorro_operaciones_usd), estadoDe(v.ahorro_operaciones_usd, "bi-check-circle", "Validado")],
                ["Ahorro monetario sin validar", usd(v.ahorro_sin_validar_usd), estadoDe(v.ahorro_sin_validar_usd, "bi-hourglass-split", "Estimado")],
                ["HH reales medidas", v.hh_medidas_validadas === null ? "—" : numero(v.hh_medidas_validadas) + " h", estadoDe(v.hh_medidas_validadas, "bi-check-circle", "Validadas en PRISMA")],
                ...v.hh_estimadas_mes.map(g => ["HH estimadas por mes (" + g.proyectos + " proyectos)", numero(g.hh_mes) + " h",
                    estado("bi-hourglass-split", "Estimadas · " + (ESTADOS_PRISMA[g.estado] || g.estado))])])));
        if (puedeRegistrar) nodos.push(formulario());
        contenedor.replaceChildren(...nodos);
    }

    // ----- Registro de lo que PRISMA no entrega -----
    function campo(titulo, control, clase = "col-12 col-md-4") {
        const col = el("div", clase);
        const rotulo = el("label", "form-label small text-body-secondary mb-1", titulo);
        control.id = "regional_" + Math.random().toString(36).slice(2);
        rotulo.htmlFor = control.id;
        col.append(rotulo, control);
        return col;
    }

    function opciones(select, lista) {
        select.replaceChildren(...lista.map(([valor, texto]) => {
            const o = el("option", "", texto);
            o.value = valor;
            return o;
        }));
    }

    function formulario() {
        const caja = el("details", "regional-registro");
        caja.append(el("summary", "fw-bold", "Registrar valor hora, ahorro monetario, costos y ejecuciones asistidas"));
        const form = el("form", "row g-2 mt-1");
        const tipo = el("select", "form-select form-select-sm"), destino = el("select", "form-select form-select-sm"),
            mes = el("input", "form-control form-control-sm"), valor = el("input", "form-control form-control-sm"),
            validado = el("select", "form-select form-select-sm"), nota = el("input", "form-control form-control-sm");
        mes.type = "month"; mes.required = true;
        mes.value = new Date().toLocaleDateString("en-CA").slice(0, 7);
        valor.required = true; valor.inputMode = "decimal";
        nota.maxLength = 300;
        opciones(tipo, Object.entries(TIPOS).map(([k, t]) => [k, t[0]]));
        opciones(validado, [["", "Sin validar (estimado)"], ["FINANZAS", "Finanzas"], ["OPERACIONES", "Operaciones"]]);
        const campoValidado = campo("Validado por", validado);
        const enviar = el("button", "btn btn-sm btn-info", "Guardar");
        enviar.type = "submit";
        const mensaje = el("div", "small");
        mensaje.setAttribute("role", "status");
        const pie = el("div", "col-12 d-flex gap-3 align-items-center");
        pie.append(enviar, mensaje);
        const campoDestino = campo("Proyecto o país", destino);
        form.append(campo("Dato", tipo), campoDestino, campo("Mes", mes), campo("Valor", valor), campoValidado, campo("Nota (opcional)", nota), pie);
        const lista = el("div", "mt-3");
        caja.append(form, lista);

        let paises = [], proyectos = [];
        function ajustar() {
            const esPais = TIPOS[tipo.value][1] === "pais";
            opciones(destino, (esPais ? paises.map(p => [p.codigo, p.nombre]) : proyectos.map(p => [p.id, p.nombre])));
            campoValidado.hidden = tipo.value !== "AHORRO_REAL";
            if (campoValidado.hidden) validado.value = "";
        }
        async function refrescar() {
            const registrados = await pedir("/tablero-datos");
            const nombre = d => d.pais_codigo
                ? (paises.find(p => p.codigo === d.pais_codigo) || {}).nombre || d.pais_codigo
                : (proyectos.find(p => p.id === d.proyecto_id) || {}).nombre || "Proyecto " + d.proyecto_id;
            lista.replaceChildren(tabla("Datos registrados", ["Dato", "Proyecto o país", "Mes", "Valor", "Validado por", ""], registrados.map(d => {
                const accion = el("span");
                if (puedeAnular) {
                    const b = el("button", "btn btn-sm btn-outline-danger", "Anular");
                    b.type = "button";
                    b.addEventListener("click", async () => {
                        if (!window.confirm("¿Anular este dato? Dejará de sumarse en el tablero.")) return;
                        try {
                            await pedir("/tablero-datos/" + d.id + "/anular", { method: "PATCH" });
                            await cargar();
                        } catch (error) { mensaje.textContent = error.message; }
                    });
                    accion.append(b);
                }
                return [(TIPOS[d.tipo] || [d.tipo])[0], nombre(d), d.mes, numero(d.valor, 4),
                    d.tipo !== "AHORRO_REAL" ? "—" : { FINANZAS: "Finanzas", OPERACIONES: "Operaciones" }[d.validado_por] || "Sin validar", accion];
            })));
        }
        tipo.addEventListener("change", ajustar);
        caja.addEventListener("toggle", async () => {
            if (!caja.open || proyectos.length) return;
            try {
                [paises, proyectos] = await Promise.all([pedir("/paises"), pedir("/proyectos")]);
                ajustar();
                await refrescar();
            } catch (error) { mensaje.textContent = error.message; }
        });
        form.addEventListener("submit", async evento => {
            evento.preventDefault();
            enviar.disabled = true;
            try {
                const esPais = TIPOS[tipo.value][1] === "pais";
                await pedir("/tablero-datos", { method: "POST", body: JSON.stringify({
                    tipo: tipo.value, [esPais ? "pais_codigo" : "proyecto_id"]: destino.value, mes: mes.value,
                    valor: valor.value, validado_por: validado.value || null, nota: nota.value
                }) });
                await cargar(true);
            } catch (error) {
                mensaje.textContent = error.message;
            } finally {
                enviar.disabled = false;
            }
        });
        return caja;
    }

    async function cargar(abrirRegistro = contenedor.querySelector("details[open]") !== null) {
        try {
            datos = await pedir("/dashboard/regional");
            pintar();
            const registro = contenedor.querySelector("details");
            if (registro && abrirRegistro) registro.open = true;
        } catch (error) {
            if (!datos) contenedor.replaceChildren(el("p", "text-body-secondary mb-0", "No se pudo cargar el tablero regional: " + error.message));
        }
    }

    cargar();
    window.setInterval(() => {
        // No se repinta mientras alguien está registrando un dato
        if (!contenedor.querySelector("details[open]")) cargar();
    }, INTERVALO_ACTUALIZACION_RESUMEN);
})();
