// Detalle anual (nivel 4): por cada grupo, la suma de lo que generó cada mes.
// Lo de cada mes sale del Detalle global (acumulado del mes menos acumulado del mes anterior) y se guarda al cerrar el mes.
// Los meses cerrados son definitivos; el mes en curso se muestra aparte y no entra en el total hasta que termina.
// Las funciones son puras (no consultan la base) para poder probarlas.

const { categoriaDe } = require("./capas");

const NIVEL_ANUAL = 4;

const claveMes = (anio, mes) => anio + "-" + String(mes).padStart(2, "0");

// Mes anterior de una clave AAAA-MM
function mesAnterior(clave) {
    const [anio, mes] = clave.split("-").map(Number);
    return mes === 1 ? claveMes(anio - 1, 12) : claveMes(anio, mes - 1);
}

// Meses cerrados que aún no tienen su resultado guardado: desde el primero guardado (o enero del año en curso)
// hasta el mes anterior al actual
function mesesPorCerrar(guardados, mesActual) {
    const primero = [...guardados].sort()[0] || claveMes(Number(mesActual.slice(0, 4)), 1);
    const pendientes = [];
    for (let mes = primero; mes < mesActual; mes = siguienteMes(mes)) {
        if (!guardados.has(mes)) pendientes.push(mes);
    }
    return pendientes;
}

function siguienteMes(clave) {
    const [anio, mes] = clave.split("-").map(Number);
    return mes === 12 ? claveMes(anio + 1, 1) : claveMes(anio, mes + 1);
}

// Valor de un grupo en un mes: lo acumulado al cierre del mes menos lo acumulado al cierre del anterior
function generadoEnElMes(acumulado, acumuladoAnterior) {
    if (acumulado === null || acumuladoAnterior === null) return null;
    return acumulado - acumuladoAnterior;
}

// cierres: [{ mes: "AAAA-MM", grupo_id, grupo_nombre, valor }] ya guardados (en dólares)
// enCurso: Map(grupo_id -> { nombre, valor }) con el mes en curso calculado al momento, o null
// tasaDeMes: mes -> tasa con la que se convierte el ahorro de ese mes (el dólar vale 1)
function armarDetalleAnual({ anio, mesActual, cierres, enCurso, tasaDeMes }) {
    const grupos = new Map();
    const agregarGrupo = (id, nombre) => {
        if (!grupos.has(id)) {
            const categoria = categoriaDe(nombre);
            grupos.set(id, { id, nombre, categoria: categoria ? categoria.clave : null, unidad: categoria ? categoria.unidad : null, total: 0, meses_cerrados: 0 });
        }
        return grupos.get(id);
    };
    const convertir = (grupo, mes, valor) => valor === null ? null : grupo.categoria === "ahorro" ? valor * tasaDeMes(mes) : valor;

    const meses = [];
    for (let numero = 1; numero <= 12; numero++) {
        const mes = claveMes(anio, numero);
        const estado = mes < mesActual ? "cerrado" : mes === mesActual ? "en_curso" : "pendiente";
        meses.push({ mes, estado, valores: {} });
    }
    const porMes = new Map(meses.map(m => [m.mes, m]));

    cierres.filter(c => porMes.has(c.mes)).forEach(c => {
        const grupo = agregarGrupo(c.grupo_id, c.grupo_nombre);
        const valor = convertir(grupo, c.mes, c.valor === null ? null : Number(c.valor));
        porMes.get(c.mes).valores[c.grupo_id] = valor;
        if (valor !== null) { grupo.total += valor; grupo.meses_cerrados++; }
    });
    // El mes en curso se ve, pero no suma: todavía no pasó
    const actual = porMes.get(mesActual);
    if (actual && enCurso) {
        enCurso.forEach((dato, id) => {
            const grupo = agregarGrupo(id, dato.nombre);
            actual.valores[id] = convertir(grupo, mesActual, dato.valor);
        });
    }
    const lista = [...grupos.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
    return { anio, grupos: lista, meses };
}

module.exports = { NIVEL_ANUAL, mesAnterior, siguienteMes, mesesPorCerrar, generadoEnElMes, armarDetalleAnual };
