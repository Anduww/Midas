// Motor de ecuaciones: usa variables personalizadas, variables de PRISMA y métricas activas del proyecto.
// Sin eval: se lee a mano número por número.

class ErrorEcuacion extends Error {}

// La variable existe, pero PRISMA todavía no tiene su valor: se informa el motivo y nunca se calcula con cero
class ErrorSinDato extends ErrorEcuacion {}

function construirContexto(proyectoId, variablesFilas, metricasFilas, variablesPrisma) {
    const variables = new Map();
    const sinDato = new Map();

    // Carga una lista de variables y devuelve qué nombres vio y cuáles vio repetidos.
    // Dentro del mismo proyecto, un nombre repetido solo puede ser de países distintos.
    function agregar(lista) {
        const vistos = new Set();
        const repetidas = new Set();
        lista.forEach(v => {
            const k = v.nombre.toLowerCase();
            if (vistos.has(k)) repetidas.add(k);
            vistos.add(k);
            variables.set(k, { nombre: v.nombre, valor: Number(v.valor) });
        });
        return { vistos, repetidas };
    }

    // Primero las generales; las del proyecto las reemplazan si se llaman igual
    const generales = agregar(variablesFilas.filter(v => v.proyecto_id === null));
    const delProyecto = agregar(variablesFilas.filter(v => v.proyecto_id === proyectoId));

    // Nombres ambiguos: repetidos (por país) y que nadie más resuelve.
    // Una general repetida no es problema si el proyecto tiene su propia variable con ese nombre.
    const ambiguas = new Set();
    generales.repetidas.forEach(k => { if (!delProyecto.vistos.has(k)) ambiguas.add(k); });
    delProyecto.repetidas.forEach(k => ambiguas.add(k));

    const metricas = new Map(metricasFilas.map(m => [m.nombre.toLowerCase(), m]));
    (variablesPrisma || []).forEach(variable => {
        const nombre = variable.nombre.toLowerCase();
        variables.delete(nombre);
        ambiguas.delete(nombre);
        if (variable.valor !== null && Number.isFinite(variable.valor)) {
            variables.set(nombre, {
                nombre: variable.nombre,
                valor: variable.valor
            });
        } else {
            sinDato.set(nombre, variable);
        }
    });
    return { variables, metricas, ambiguas, sinDato };
}

const ES_PALABRA = /[\p{L}\p{N}_]/u;

function evaluar(texto, ctx, pila = []) {
    if (pila.length > 10) throw new ErrorEcuacion("Hay demasiadas métricas anidadas");

    const nombres = [...ctx.variables.keys(), ...ctx.metricas.keys(), ...ctx.sinDato.keys()].sort((a, b) => b.length - a.length);
    const bajo = texto.toLowerCase();
    const usadas = [];
    const tokens = [];
    let i = 0;

    while (i < texto.length) {
        const c = texto[i];
        if (/\s/.test(c)) { i++; continue; }

        // 1. ¿Empieza aquí el nombre de una variable o de una métrica? (el más largo primero)
        const nombre = nombres.find(n =>
            bajo.startsWith(n, i) && !ES_PALABRA.test(texto[i + n.length] || ""));
        if (nombre) {
            if (ctx.variables.has(nombre)) {
                if (ctx.ambiguas.has(nombre)) {
                    throw new ErrorEcuacion('La variable "' + nombre + '" existe para varios países en este proyecto. Desactiva las que sobren o usa nombres distintos (ej. "' + nombre + ' CO")');
                }
                const v = ctx.variables.get(nombre);
                tokens.push({ t: "n", v: v.valor });
                usadas.push({ tipo: "variable", nombre: v.nombre, valor: v.valor });
            } else if (ctx.sinDato.has(nombre)) {
                const v = ctx.sinDato.get(nombre);
                throw new ErrorSinDato('La variable "' + v.nombre + '" existe, pero aún no tiene valor en este proyecto: ' +
                    (v.motivo || "sin dato en PRISMA"));
            } else {
                if (pila.includes(nombre)) throw new ErrorEcuacion("Una métrica no puede llamarse a sí misma");
                const m = ctx.metricas.get(nombre);
                const interno = evaluar(m.ecuacion, ctx, [...pila, nombre]);
                tokens.push({ t: "n", v: interno.valor });
                usadas.push({ tipo: "metrica", nombre: m.nombre, valor: interno.valor });
            }
            i += nombre.length;
            continue;
        }

        // 2. Número (acepta 12,5 o 12.5)
        const num = /^\d+(?:[.,]\d+)?/.exec(texto.slice(i));
        if (num) {
            tokens.push({ t: "n", v: Number(num[0].replace(",", ".")) });
            i += num[0].length;
            continue;
        }

        // 3. Operadores
        if ("+-*/%^()".includes(c)) {
            tokens.push({ t: c });
            i++;
            continue;
        }

        // 4. Palabra desconocida u otro símbolo
        const palabra = /^[\p{L}\p{N}_]+/u.exec(texto.slice(i));
        if (palabra) {
            throw new ErrorEcuacion('"' + palabra[0] + '" no es una variable ni una métrica activa de este proyecto');
        }
        throw new ErrorEcuacion('Símbolo no permitido: "' + c + '" (usa + - * / % ^ y paréntesis)');
    }

    if (tokens.length === 0) throw new ErrorEcuacion("La ecuación está vacía");

    // Lector: suma/resta -> multiplicación/división/módulo -> potencia -> número o paréntesis
    let pos = 0;
    const mirar = () => tokens[pos] && tokens[pos].t;

    function suma() {
        let x = producto();
        while (mirar() === "+" || mirar() === "-") {
            const op = tokens[pos++].t;
            const y = producto();
            x = op === "+" ? x + y : x - y;
        }
        return x;
    }
    function producto() {
        let x = unario();
        while (mirar() === "*" || mirar() === "/" || mirar() === "%") {
            const op = tokens[pos++].t;
            const y = unario();
            if ((op === "/" || op === "%") && y === 0) {
                throw new ErrorEcuacion(op === "/" ? "División entre cero" : "No se puede calcular módulo entre cero");
            }
            x = op === "*" ? x * y : op === "/" ? x / y : x % y;
        }
        return x;
    }
    function unario() {
        if (mirar() === "-") { pos++; return -unario(); }
        if (mirar() === "+") { pos++; return unario(); }
        return potencia();
    }
    function potencia() {
        const base = primario();
        if (mirar() === "^") { pos++; return Math.pow(base, unario()); }
        return base;
    }
    function primario() {
        const tk = tokens[pos];
        if (!tk) throw new ErrorEcuacion("La ecuación está incompleta (falta un valor al final)");
        if (tk.t === "n") { pos++; return tk.v; }
        if (tk.t === "(") {
            pos++;
            const x = suma();
            if (mirar() !== ")") throw new ErrorEcuacion("Falta cerrar un paréntesis");
            pos++;
            return x;
        }
        throw new ErrorEcuacion('Operador "' + tk.t + '" en un lugar donde se esperaba un valor');
    }

    const valor = suma();
    if (pos < tokens.length) {
        throw new ErrorEcuacion(tokens[pos].t === ")" ? "Sobra un paréntesis" : "Falta un operador entre dos valores");
    }
    if (!Number.isFinite(valor)) throw new ErrorEcuacion("El resultado no es un número válido");

    // Detalle sin repetidos
    const vistos = new Set();
    const detalle = usadas.filter(u => { const k = u.tipo + u.nombre; if (vistos.has(k)) return false; vistos.add(k); return true; });
    return { valor: Math.round(valor * 1e6) / 1e6, detalle };
}

module.exports = { ErrorEcuacion, ErrorSinDato, construirContexto, evaluar };
