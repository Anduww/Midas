const test = require("node:test");
const assert = require("node:assert");
const { crearPermisos, permisosPorDefecto, normalizar, CLAVES } = require("../permisos");

// Base falsa en memoria con rol_permiso y rol_configurado
function basePrueba() {
    let permisos = [];
    const configurados = new Set();
    const consulta = async (sql, params = []) => {
        if (/^SELECT rol, permiso FROM public.rol_permiso/.test(sql)) return { rows: permisos };
        if (/^SELECT rol FROM public.rol_configurado/.test(sql)) return { rows: [...configurados].map(rol => ({ rol })) };
        if (/^DELETE FROM public.rol_permiso/.test(sql)) { permisos = permisos.filter(f => f.rol !== params[0]); return {}; }
        if (/INSERT INTO public.rol_permiso/.test(sql)) { permisos.push({ rol: params[0], permiso: params[1] }); return {}; }
        if (/INSERT INTO public.rol_configurado/.test(sql)) { configurados.add(params[0]); return {}; }
        return { rows: [] };
    };
    return { query: consulta, connect: async () => ({ query: consulta, release() {} }) };
}

test("sin configuración, cada rol tiene los permisos de siempre", async () => {
    const p = crearPermisos({ pool: basePrueba() });
    assert.strictEqual(await p.tiene("admin", "variables.crear"), true);
    assert.strictEqual(await p.tiene("admin", "variables.eliminar"), false);
    assert.strictEqual(await p.tiene("usuario", "panel.ver"), false);
    assert.deepStrictEqual(await p.delRol("admin_super"), CLAVES);
});

test("guardar cambia los permisos y respeta los límites de cada rol", async () => {
    const p = crearPermisos({ pool: basePrueba() });
    const r = await p.guardar({
        admin: ["usuarios.gestionar", "roles.editar", "inventado"],
        usuario: [],
        admin_super: []
    }, 1);
    // roles.editar es solo de Admin Super; lo desconocido se descarta; la consulta básica se conserva
    assert.deepStrictEqual(r.admin, ["resumen.ver", "usuarios.gestionar"]);
    assert.deepStrictEqual(r.usuario, ["resumen.ver"]);
    assert.deepStrictEqual(r.admin_super, CLAVES);
    assert.strictEqual(await p.tiene("admin", "variables.crear"), false);
    assert.strictEqual(await p.tiene("admin", "usuarios.gestionar"), true);
});

test("normalizar y valores por defecto", () => {
    assert.ok(permisosPorDefecto("usuario").includes("resumen.ver"));
    assert.deepStrictEqual(normalizar("usuario", ["actividad.ver"]), ["resumen.ver", "actividad.ver"]);
});
