# Continuación de beta y sincronización con GitHub

3 de diciembre de 2026. Rama de trabajo: `fix/beta-externa-2026-11-17`.

## Punto de partida comprobado

- GitHub `main`: `1a2ab3b5402950b9886e7f0490e1cbdf57e3827b`.
- HEAD local inicial: `769f0cf98198194f53579150a7ef4df02fb8936a`.
- Los commits `d78ada6` y `769f0cf`, con cambios en 71 archivos, estaban únicamente en local. La rama no aparecía en `git ls-remote origin`.
- Los PR #1 y #2 figuran integrados en GitHub. Se conserva esa base y todo el trabajo posterior del 17 de noviembre.
- `AGENTS.md` ya estaba sin seguimiento. Se conserva sin editar ni incluir en la entrega.
- Los manuales e instrucciones del directorio padre no forman parte de este repositorio. No se trasladan a la raíz desplegable.

El adjunto recibido contiene la instrucción de implementación para beta externa, no el informe original de auditoría. No se encontró ese informe completo en el workspace. La matriz histórica de hallazgos de `BETA_ENTREGA.md` se conserva como trazabilidad anterior; esta continuación contrasta la instrucción, el código y las pruebas, sin afirmar una nueva lectura del informe ausente.

## Correcciones de esta continuación

| Requisito | Cambio | Verificación y límite |
| --- | --- | --- |
| Sesiones revocadas y privacidad de caché | Se comprueban identidad con Auth y sesión activa con `beta_sync_status` antes de abrir la copia privada de una cuenta. La misma comprobación protege el retorno a la pestaña. Se conserva el caché, pero no se muestra si la validación falla. | Cinco pruebas con respuestas controladas: sesión válida, revocada, otra identidad, fallo de red y respuesta SQL demorada. Las pruebas SQL existentes comprueban la revocación en PostgreSQL aislado. Falta Auth real en staging. |
| Error de inicialización | Un fallo de red inicial deja un mensaje y mantiene la cuenta oculta. Un fallo de almacenamiento no se interpreta como autorización para mostrar datos privados. Se corrige además un texto mal codificado de almacenamiento. | Lint, TypeScript, build y pruebas locales. No se borran datos para recuperar el acceso. |
| Dependencias | `cross-spawn` pasa de 7.0.6 a 7.1.2 dentro del rango admitido por ESLint. No cambia ninguna dependencia directa ni se fuerza un downgrade. | `npm audit` completo y de producción: cero vulnerabilidades reportadas al consultar el 3 de diciembre. Es un resultado fechado, no una garantía permanente. |
| Respaldo en GitHub sin publicar | `vercel.json` desactiva despliegues Git únicamente para esta rama. La versión en revisión puede subirse sin publicar su Preview automático. | Configuración documentada por Vercel. Otras ramas y despliegues manuales conservan su comportamiento; no se autoriza publicación ni merge. |

La comprobación de sesión usa la RPC ya preparada en la primera migración de beta. No requiere SQL nuevo. La verificación inicial es una consulta puntual de autorización; no se añade sondeo ni Realtime.

## Pruebas de esta sesión

- Baseline: 126 pruebas Node aprobadas antes de editar; lint y TypeScript aprobados.
- Después de corregir: 131 pruebas Node aprobadas, incluidas las pruebas PostgreSQL aisladas y cinco casos de sesión.
- `npm run lint`, `npm run typecheck` y `npm run build`: aprobados.
- `npm audit --audit-level=moderate` y `npm audit --omit=dev --audit-level=moderate`: cero avisos.
- `PLAYWRIGHT_CHANNEL=chrome npm run test:browser`: ocho pruebas aprobadas, con Supabase desactivado y datos sintéticos. Incluyen dos pestañas, persistencia offline, almacenamiento bloqueado, exportación de 65 notas, migración, móvil y teclado.

Los reportes anteriores y actuales quedan en el directorio padre. No se suben datos de prueba ni artefactos del navegador al repositorio. Los resultados actuales se revisan antes del push. Los avisos de Node sobre detección de módulos no son fallos de las pruebas.

## Base de datos y servicios externos

Las dos migraciones preparadas el 17 de noviembre se conservan sin cambios:

1. Inspeccionar staging con `supabase/beta-preflight.sql` y revisar diferencias.
2. Aplicar `supabase/migrations/20261117125441_beta_operations.sql`.
3. Aplicar `supabase/migrations/20261117125444_beta_admin.sql`.
4. Probar Auth, RLS, MFA, CAPTCHA, correos y dos cuentas/dispositivos reales antes de aprobar producción.

No ejecutar el baseline `schema.sql` completo para actualizar una instalación existente. La aplicación nueva exige estas RPC; subir la rama no aplica migraciones. Se mantiene el plan de despliegue y reversión de `supabase/BETA.md`: frontend y SQL compatibles, copias previas y reversión sin restaurar escrituras directas ni resucitar cachés.

No se inspeccionaron las cuentas de Supabase y Vercel: `GEMINI.md` restringe sus MCP y la alternativa de navegador no estaba disponible. El estado exitoso de Vercel registrado en GitHub para `1a2ab3b` no certifica el despliegue productivo actual. No se presume que una migración local esté aplicada remotamente.

Las variables y entornos necesarios están en `README.md` y `.env.example`. No se incorporan credenciales, claves de servicio, datos de usuarias ni variables de producción. No se modifican configuración externa, infraestructura o facturación.

## Revisión pendiente antes de habilitar la beta

- [ ] Revisión del PR y comprobación de Actions en GitHub; protección de rama y checks requeridos siguen siendo configuración externa.
- [ ] Informe original disponible para cerrar la trazabilidad de hallazgos que no aparezcan en la entrega histórica.
- [ ] Staging aislado, migraciones aprobadas y pruebas reales de Auth/RLS/MFA/CAPTCHA/correos.
- [ ] Backup y restauración ensayados; soporte, responsable y política de conservación definidos.
- [ ] Autorización expresa para merge, SQL productivo y publicación de un frontend compatible.

Se conservan catálogo, contenido aprobado, assets, IDs, slugs y datos existentes. La beta sigue sin cobros. El modo invitado continúa local, sin usuarios anónimos en Supabase. Ninguna comprobación aislada se presenta como validación productiva.

## Fuentes contrastadas

- [Aviso de cross-spawn y versiones corregidas](https://github.com/advisories/GHSA-ghv9-86vm-4v8m).
- [Configuración oficial de despliegues Git por rama en Vercel](https://vercel.com/docs/project-configuration/git-configuration#git.deploymentenabled).
- [Sesiones de Supabase y vigencia de tokens](https://supabase.com/docs/guides/auth/sessions).
