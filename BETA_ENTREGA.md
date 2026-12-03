# Entrega técnica para beta externa

17 de noviembre de 2026. Estado: implementación local preparada; no desplegada.

Actualización del 3 de diciembre de 2026: ver [la continuación y sincronización con GitHub](./SINCRONIZACION_2026-12-03.md). Se conserva esta entrega como registro histórico. La continuación añade comprobación de sesión antes de mostrar caché privado y actualiza `cross-spawn` a 7.1.2. La consulta actual de SCA reporta cero vulnerabilidades; reemplaza el pendiente de dependencias del 17 de noviembre para esta versión. Las verificaciones productivas y la autorización de publicación continúan pendientes.

## Base y preservación

- Rama: `fix/beta-externa-2026-11-17`.
- Base: `main`, `1a2ab3b5402950b9886e7f0490e1cbdf57e3827b`, misma referencia que la auditoría adjunta.
- El único cambio previo era `AGENTS.md` sin seguimiento. Se conservó y no se incluyó como trabajo de esta entrega.
- El PR de integridad anterior ya estaba incorporado: `1e5dc5a`, PR #1. No se trabajó sobre su rama ni se mezcló con una funcionalidad editorial nueva.
- Se leyeron `GEMINI.md`, `EXPEDIENTE_TECNICO.md` y el informe completo. Las recomendaciones del informe se contrastaron con el código; su SQL no se tomó como evidencia del estado efectivo de Supabase.
- No se usaron MCP de Supabase o Vercel, credenciales privilegiadas, migraciones remotas, escrituras productivas, publicación, merge ni contratación.

## Implementado y relación con la auditoría

| Hallazgos | Resultado implementado | Estado de verificación |
| --- | --- | --- |
| A01, A02, A07, A08 / B02 | Outbox por operaciones; UUID de pedido; recibos idempotentes; tombstones remotos; revisión de servidor; época de borrado; RPC transaccional para reinicio/borrado. Nunca se resube la unión del caché descargado. | Comportamiento local y PostgreSQL aislado probado; pendiente aplicar y repetir en staging real. |
| A04, A05, A06, S11 / B04 | IndexedDB transaccional para contenido y outbox, Web Locks para sincronización/borradores, validación completa y errores visibles. Los formularios esperan un resultado durable antes de retirar el borrador. Conflictos conservados y descarga de emergencia. | Fallos de cuota/bloqueo, dos pestañas reales y migración anterior probados. |
| S01, A06 / B04 | Importación invitada confirmada, opción de continuar sin importar, reserva atómica entre cuentas, reanudación y copia de borradores sin sobrescribir. El origen solo sale del espacio invitado después de verificar el resultado y queda archivado en la cuenta. | Repositorio, fallos por paso y copias de borradores probados; recorrido autenticado real pendiente. |
| S02, S13, S14 / B05 | Login primero, cuenta válida directa, invitado secundario local, registro, confirmación, recuperación/cambio de contraseña, salida local/global, preferencia real de cookies en navegador/SSR/renovación y destinos permitidos. Memoria oculta al cambiar identidad o restaurar una página privada. | Login/invitado y SDK de cookies probados. Correo, CAPTCHA y sesiones reales requieren staging. |
| A03, A09 / B07 | Exportación completa por cursor aunque solo haya 20 notas en pantalla; comprobación de revisión antes/después. Incluye pendientes, conflictos, borradores locales y fuentes recuperadas. Reinicio, contenido y cuenta son acciones distintas. | 65 notas en navegador, 65 notas y 1301 pausas con límite API simulado de siete, y borrados SQL probados. Eliminación GoTrue real pendiente. |
| S04, S05, A12 / B01 | FK compuesta de propiedad, lecturas RLS propias con sesión vigente, revocación de escrituras directas incluso grants de columnas y funciones con comprobaciones internas. Preflight y migraciones separadas. | A/B/anon/admin y JWT revocado probados en PostgreSQL aislado. Configuración real no consultada ni modificada. |
| S03 / B03 | Se revoca `claim_billing_email`; el trigger deja de bloquear altas por correos de compra no verificados. No se concede acceso por correo declarado. | Probado en SQL aislado. Vínculos previos permanecen para revisión, sin concederles nuevos derechos. |
| S06, A16 / B09 | Acceso beta explícito, sin cobros ni suscripción operativa. `BETA_MODE=true` impide el paywall incluso con la bandera anterior activada. Se oculta la oferta comercial en los flujos de beta. Nuevos perfiles `free_beta`; los existentes conservan su información. | Código/build y texto visible de beta probados. Facturación futura fuera de alcance. |
| S07, S08, S09 / B08 | Cuotas atómicas y límites en la vía confiable de escritura; CAPTCHA enviado a Supabase Auth en login, alta, reenvío, recuperación y acceso administrativo. | Cuotas/validación SQL probadas. CAPTCHA, SMTP, confirmación, contraseñas filtradas y límites efectivos de Auth pendientes de configurar/verificar. |
| S12, A15 / B10 | MFA TOTP en administración, `aal2` exigido en servidor, pedidos de acceso idempotentes vinculados al actor, auditoría sin diarios y listado paginado. | Permisos, doble envío, cambio de actor y paginación SQL probados. MFA con Auth real pendiente. |
| A10, A11 / B11 | Se extraen repositorio, protocolo, selección de lotes, validación, borradores, política de sesión y archivos de recuperación del estado global. Contratos tipados y validación en los límites. | TypeScript y pruebas de comportamiento. No se presentan tipos manuales como un esquema generado desde producción. |
| A13, A14 / B06 | CI preparada con tests, lint, TypeScript, audit, build y navegador. Node 24.x fijado. Next y lockfile actualizados. | Checks locales ejecutados. Actions, protección de rama y separación real de entornos pendientes de activar manualmente. |
| S10 / B12 | CSP, nosniff, frame restrictions, Referrer/Permissions Policy, respuestas de sesión private/no-store, foco de diálogos y semántica progressbar. Proxy trasladado a `src/proxy.ts`, ubicación que esta versión ejecuta. | GET real 307 a login, navegador móvil/teclado y build probados. CSP con servicios reales pendiente. |
| B13, B14 | Alcance honesto de avisos/offline; procedimiento de incidente, despliegue y reversión. | Sin prometer push cerrado, offline completo ni restauración operativa que no se ejecutó. |

Se conservaron los controles existentes correctos: grants de columnas para roles/acceso, autorización interna de RPC privilegiadas, separación administrativa de diarios, catálogo y política pura del recorrido. El uso de `SECURITY DEFINER` se revisó por controles y permisos, no como una vulnerabilidad por sí mismo.

## Datos anteriores, conflictos y borradores

Las claves v1/v2, espacios por UUID y reclamaciones previas se reconocen. No se consumen al abrir o cancelar el registro. Una reclamación antigua solo se recupera para su `claimedBy`, nunca para otra cuenta ni para la invitada activa. Datos inválidos no se filtran, truncan ni reemplazan silenciosamente: se conserva el original y se informa.

Para cachés de cuentas ya sincronizadas, el protocolo anterior no permite saber si una fila ausente fue borrada remotamente o nunca llegó a subir. Se guarda una copia de recuperación y se pide revisión antes de reincorporarla. Esta decisión evita resucitar datos históricos por una inferencia insegura. Las copias completas y locales incluyen esa recuperación y las reclamaciones reconocidas. No se mezclan automáticamente preferencias personales de invitada con la cuenta.

Si una copia antigua declara varias identidades, se informa y conserva sin atribuirla ni exportarla a una cuenta arbitraria. Su recuperación requiere revisar titularidad con la persona responsable; conservar las claves originales antes de retirar datos del sitio. No se presupone que existan casos así en producción, que no se inspeccionó.

Notas y pausas son inmutables por UUID. Colisiones de contenido se conservan como conflictos. Fotografías y perfil requieren revisión optimista de servidor; dos pestañas también comparan su base dentro de la transacción local. La revisión global es conservadora y puede detectar conflicto entre cambios independientes. La usuaria descarga las versiones antes de elegir aplicar sus cambios. Un conflicto anterior a un borrado general nunca se reenvía automáticamente en la época nueva.

La importación conserva fotografías invitadas diferentes como notas de archivo, sin sustituir la fotografía de la cuenta. Una fotografía extensa se divide en partes completas para respetar el límite por nota. El origen queda archivado y exportable. Mientras existe una reserva, otra pestaña invitada no modifica ese recorrido: conserva su borrador y puede reintentar después de completar la incorporación.

Los borradores conservan sus claves y tienen copias separadas ante conflictos. Se copian con bloqueos de origen/destino y sin sobrescribir un borrador de cuenta. Solo se retira un origen cuyo texto coincide exactamente con su copia verificada. Un texto cambiado mientras tanto se conserva. Otros dispositivos y pestañas pueden conservar borradores propios: no se prometen borrados remotos de textos que nunca se subieron.

Cerrar sesión vacía memoria y navegación privada; conserva operaciones y borradores por UUID para reautenticarse en la misma cuenta. No los convierte en invitada ni los entrega a la siguiente cuenta. Esta separación no cifra el disco ni protege frente a quien controla el perfil del navegador. Usar un perfil propio en dispositivos compartidos. Sin conexión para validar una cuenta, se oculta su espacio; el contenido conservado queda pendiente, sin conversión automática a invitada.

La casilla de sesión cambia cookies persistentes frente a cookies de sesión también al renovar. No promete cerrar siempre al cerrar el navegador: algunos navegadores restauran cookies de sesión. La revocación de refresh tokens no implica invalidación instantánea de todo JWT; las lecturas y operaciones de esta beta comprueban además la sesión vigente en SQL.

## Exportación y borrado

- **Copia completa:** descarga todas las páginas de la cuenta, incluidos registros no mostrados, y comprueba un snapshot estable. Puede leerse aunque una cuota o un conflicto impida escribir. Añade operaciones, conflictos y borradores de este navegador. No puede recuperar un borrador que solo existe en otro dispositivo.
- **Solo copia de este navegador:** rescate explícitamente local cuando falta red o almacenamiento. No se anuncia como copia completa del servidor. Un borrador que no pudo guardarse se descarga desde el formulario que todavía lo muestra.
- **Reiniciar recorrido:** borra progreso y fecha de regalo; conserva notas, pausas y fotografías.
- **Borrar contenido personal:** borra registros y restablece preferencias personales. Conserva identidad, correo Auth y acceso. Al seguir usando la aplicación vuelve a registrarse actividad nueva. No confirma finalización si el pedido sigue pendiente o en conflicto; conserva las copias de recuperación hasta confirmar.
- **Eliminar cuenta:** confirmación explícita, sesión vigente, identidad ligada al pedido, revocación de sesiones y cascada Auth/perfil/contenido. No necesita vaciar antes una cola que alcanzó su cuota. Si falla la limpieza local después de eliminar Auth, se distingue ese resultado del fallo de eliminación y se oculta la memoria.

Las claves de otras cuentas y reclamaciones ajenas no se retiran al borrar un espacio. Se preparó y probó un validador de exportaciones; no hay interfaz de restauración universal de archivos. La recuperación disponible es la copia anterior del navegador, la importación invitada y la revisión de conflictos. Para restaurar un archivo, revisar sus versiones y preparar una importación específica, sin ejecutar sus pedidos exportados ni confiar en sus roles/planes.

## Pruebas y alcance real

Comandos ejecutados desde la raíz desplegable:

```sh
npm run test
npm run lint
npm run typecheck
npm run build
npm audit --audit-level=moderate
```

Playwright ejecutado con Chrome local y Supabase desactivado en localhost:3017. Los reportes de la sesión quedan en `../beta-qa/browser-results/report.json`, capturas sintéticas y `../beta-test-results.txt`. Para reproducir usar `npm run test:browser`; Chromium es el navegador predeterminado de CI.

Resultado final: **126/126 pruebas de Node aprobadas**, incluidas las comprobaciones PostgreSQL y de reversión; **8/8 pruebas de navegador aprobadas**. `npm run verify` terminó con código 0: tests, lint, TypeScript y build de Next 16.4.6. El reporte completo está en `../beta-verify-final.txt`.

La última consulta de SCA informa **14 avisos altos en la cadena de desarrollo**, derivados de `picomatch` y propagados a sus dependientes de ESLint. La [ficha GHSA-fc5q-39xc-vjpf](https://github.com/advisories/GHSA-fc5q-39xc-vjpf), actualizada el 17/11/2026, no publica una versión corregida. `npm ls picomatch` confirma esa cadena de herramientas; `npm audit --omit=dev --audit-level=moderate` termina con código 0 y cero avisos. Esto no certifica todo el código compilado del framework. Una consulta anterior había devuelto cero; el resultado final reemplaza ese dato.

No se ejecutó `npm audit fix --force`: proponía bajar `eslint-config-next` a una versión incompatible. La CI conserva SCA completo como bloqueo hasta una actualización corregida o una excepción específica revisada; no hay una exclusión global para ocultar el aviso. Este pendiente de herramientas no demora las correcciones de integridad ya implementadas, pero impide afirmar que todos los controles de publicación están en verde.

Se inspeccionaron los 16 commits locales con patrones de claves privadas/tokens, sin coincidencias. Es un escaneo acotado, no una certificación histórica integral. El escaneo U+2014 de la aplicación solo señaló el `AGENTS.md` local preexistente; se preservó conforme al pedido de no sobrescribir cambios locales. El catálogo, assets y CSS de marca no cambiaron.

Cobertura: dos cuentas locales aisladas; dos pestañas concurrentes; simulación de dos dispositivos y borrado offline; reintentos/receipts; respuestas antiguas; épocas; almacenamiento lleno/bloqueado; v1/v2; importación cancelada antes de consentimiento y reanudada por paso; fotografías en conflicto; exportación multipágina; roles, propietario, sesiones revocadas y administración; móvil 320/375, Tab, Escape y retorno de foco.

PostgreSQL se ejecutó con PGlite, esquema Auth sintético y datos inventados. No equivale a probar GoTrue, PostgREST, SMTP o la configuración desplegada. Las pruebas antiguas de inspección de código se conservan; los nuevos casos de integridad no dependen de buscar cadenas en SQL como prueba de permisos.

Pendiente de verificar: correos reales y enlaces vencidos/reutilizados, dos dispositivos físicos autenticados, recuperación/cambio/logout con Supabase real, sesiones y MFA reales, CAPTCHA sin bloquear a usuarias legítimas, lector de pantalla, iOS/Android físicos, contraste medido, CWV y restauración de backup real. Las pruebas de navegador bloquean service workers; la política de caché tiene su suite específica, sin atribuirle offline completo.

## Migraciones y variables

Orden y contratos completos en [supabase/BETA.md](./supabase/BETA.md):

1. `beta-preflight.sql`: inspección de solo lectura; comparar configuración real y recuentos de anomalías.
2. `migrations/20261117125441_beta_operations.sql`.
3. `migrations/20261117125444_beta_admin.sql`.

No aplicar `schema.sql` completo para actualizar una instalación existente. No validar ni corregir masivamente filas históricas sin revisión. Los constraints `NOT VALID` mantienen los registros anteriores y protegen escrituras nuevas. Los límites iniciales se describen en la documentación de SQL; una importación grande puede requerir reanudación o un ajuste revisado de cuota, no descartar filas.

Variables por entorno y sin secretos en [README.md](./README.md) y `.env.example`. El secreto de Turnstile se configura directamente en Supabase Auth, no en el repositorio ni en una variable pública. No se agrega service role.

## Pasos manuales antes de publicar

1. Crear o seleccionar staging aislado y comprobar el destino efectivo de variables. Production, Preview y Development no comparten datos productivos de prueba. No se creó ni contrató infraestructura.
2. Comprobar backup y restauración aislada; acordar RPO/RTO y conservación. Tomar baseline real mediante preflight y revisar diferencias.
3. Aplicar ambas migraciones en staging y desplegar allí el frontend compatible. Repetir pruebas A/B/anon/admin mediante JWT reales y PostgREST; verificar esquema Auth, eliminación y revocación reales.
4. Configurar y probar confirmación, SMTP propio, contraseñas filtradas según plan, CAPTCHA en Auth y límites por operación. Probar login administrativo con CAPTCHA y enrolar TOTP antes de mutaciones.
5. Fijar Site URL y redirect allowlist de cada entorno. Confirmación PKCE usa `/auth/callback`; recuperación usa `/auth/callback?next=/auth/actualizar-contrasena`. Para abrir confirmación en otro navegador se admite template `{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=email`; recuperación equivalente con `type=recovery`. Probarlos antes de habilitar esos templates.
6. Activar Actions y checks requeridos, proteger `main`, revisar Preview Protection y Node 24.x. La configuración está preparada; ningún ajuste remoto se efectuó.
7. Definir responsable/contacto, países, edad mínima, conservación, privacidad y canal real de soporte. Se consultaron esos datos sin inventar condiciones. No se publica un texto jurídico ni una promesa de confidencialidad absoluta.
8. Confirmar presupuesto/límites y condiciones de hosting apropiadas para la beta. Ninguna decisión de facturación del producto es requisito para corregir datos ni se activa en esta entrega.

## Despliegue y reversión

Mantener una ventana controlada de escritura durante el cambio de permisos: clientes anteriores perderán escritura directa de forma intencional. Verificar que usuarias piloto tengan copias y que operaciones anteriores sean recuperables. Aplicar SQL aprobado y frontend compatible como una misma entrega operativa; probar registro, escritura, borrado y exportación antes de invitar personas externas.

Para un incidente se prepararon `beta-emergency-readonly.sql` y `beta-resume-writes.sql`. Se probaron en PostgreSQL aislado: suspenden RPC sensibles y mantienen lecturas, sin restaurar UPDATE directo de perfiles. Son procedimientos de revisión y ejecución manual, no migraciones automáticas. Suspender nuevas altas de Auth por separado si corresponde.

No revertir a un frontend antiguo que reenvía cachés completos ni devolverle grants de escritura. Conservar IndexedDB, archivos originales, recibos, épocas y tombstones. Detener escrituras, mantener exportación/lectura, corregir hacia adelante y reanudar solo después de revisión. Una restauración de backup debe reconciliar borrados y recibos posteriores antes de aceptar cambios; el ensayo productivo no se ejecutó.

## Checklist para habilitar la beta externa

- [ ] Preflight efectivo revisado y ambas migraciones aplicadas en staging y luego mediante autorización productiva.
- [ ] Auth/RLS/MFA/CAPTCHA y A/B/dispositivos reales aprobados en staging.
- [ ] Preview y Development aislados; CI ejecutada y checks requeridos.
- [ ] Aviso de desarrollo `picomatch` resuelto o revisado de forma específica; SCA completo desbloqueado sin downgrade incompatible.
- [ ] Exportación y recuperación de piloto revisadas; backup/restauración y reversión ensayados.
- [ ] Soporte, responsable, población, privacidad y conservación definidos.
- [ ] Hosting, presupuesto y alertas acordados sin activar cobros del producto.
- [ ] Frontend compatible y SQL aprobados para publicar; smoke test productivo autorizado por separado.

La implementación y los tests locales no significan que estos checks externos estén cumplidos. La beta no se habilitó desde esta sesión.

## Referencias técnicas

Se contrastaron contratos locales del SDK y documentación primaria: [sesiones SSR de Supabase](https://supabase.com/docs/guides/auth/server-side/advanced-guide), [RLS](https://supabase.com/docs/guides/database/postgres/row-level-security) y [aviso de Next corregido por la actualización](https://github.com/vercel/next.js/security/advisories/GHSA-mfr8-8qww-v76h). La revisión de dependencias del lockfile no sustituye la verificación de configuración remota o una auditoría histórica integral de secretos.
