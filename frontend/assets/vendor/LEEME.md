# Librerías de terceros (copias locales)

El servidor de Sonda no permite cargar recursos de internet, así que MIDAS trae estas librerías dentro del proyecto
(las mismas copias que usa PRISMA, en `CL-46-PRISMA/Gestion_proyectos/static/vendor`). Ambas tienen licencia MIT.

| Carpeta | Librería | Versión |
|---|---|---|
| `bootstrap/` | Bootstrap (CSS y JS con Popper) | 5.3.2 |
| `bootstrap-icons/` | Bootstrap Icons (CSS y fuentes `woff2`/`woff`) | 1.11.1 |

No se editan: para actualizarlas, reemplaza los archivos por los de la nueva versión y comprueba que se vean todos los iconos
(`bi-...`) que usa `frontend/`.
