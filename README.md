# Enfoca Tu Ser

Aplicación de acompañamiento emocional con Next.js, React, TypeScript y Supabase opcional.

Esta rama prepara una **beta externa sin cobros**. El código y las migraciones requieren revisión y aplicación en staging antes de habilitarla. No se modificó infraestructura remota.

- [Entrega, trazabilidad, pruebas y checklist de beta](./BETA_ENTREGA.md).
- [Reconciliación local y GitHub del 3 de diciembre](./SINCRONIZACION_2026-12-03.md).
- [Migraciones, permisos y reversión de base de datos](./supabase/BETA.md).
- [Preflight de solo lectura](./supabase/beta-preflight.sql).

## Ejecutar localmente

Node.js 24.x y npm. Desde esta carpeta:

```sh
npm ci
npm run dev
```

Sin credenciales Supabase aparece primero el acceso. El botón **Entrar como invitado** habilita el recorrido local, sin crear identidades remotas. El contenido principal y las operaciones se conservan en IndexedDB; los borradores, en localStorage. La elección de invitado dura la sesión del navegador; sus datos sobreviven entre visitas.

Usar un navegador moderno con IndexedDB y Web Locks en HTTPS o localhost. Si el almacenamiento o la coordinación fallan, se informa y se conserva el texto en pantalla con descarga de emergencia.

## Variables y entornos

Copiar `.env.example` a `.env.local`. Nunca copiar secretos a variables públicas.

| Variable | Uso |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Proyecto correspondiente a cada entorno; vacías para modo local |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Widget público; la exigencia y secreto se configuran en Supabase Auth |
| `NEXT_PUBLIC_SUPPORT_URL` | Canal real de soporte; no se sustituye por la agenda de regalo |
| `NEXT_PUBLIC_GIFT_CHAT_URL` | Agenda aprobada para la charla |
| `ENFOCA_SITE_URL` | Origen canónico privado, distinto en Development, Preview y Production |
| `ENFOCA_INTERNAL_ACCESS_MODE` | `open` en beta; `restricted` conserva la restricción del piloto interno |
| `ENFOCA_INTERNAL_ALLOWED_EMAILS` | Lista privada, solo para piloto restringido |
| `ENFOCA_UNLOCK_INTERVAL_MODE` | `definitive`: 12 horas; `pilot`: 1 minuto |
| `NEXT_PUBLIC_ENFORCE_SUBSCRIPTION` | Mantener `false`; esta versión tiene `BETA_MODE=true` y no activa membresías |
| `NEXT_PUBLIC_MEMBERSHIP_CHECKOUT_URL` | Inactiva en esta beta |

Preview y Development deben usar un Supabase aislado. No ejecutar pruebas de escritura con variables de producción. No se usa Realtime ni una clave service role.

## Base de datos

No ejecutar `schema.sql` completo sobre una instalación existente. Es un baseline histórico para pruebas o instalaciones nuevas aisladas, seguido de las migraciones. El procedimiento y el orden están en [supabase/BETA.md](./supabase/BETA.md).

Las escrituras de esta beta requieren ambas migraciones. La aplicación falla de forma visible y conserva su cola si las RPC todavía no existen. La versión anterior queda sin escrituras directas después del cambio de permisos.

## Verificación

```sh
npm run test
npm run lint
npm run typecheck
npm run build
npm audit --audit-level=moderate
npx playwright install chromium
npm run test:browser
```

Las pruebas de PostgreSQL usan PGlite local con Auth sintético y sin red. Playwright levanta localhost:3017 con Supabase desactivado; por defecto utiliza Chromium instalado con Playwright. Puede usarse `PLAYWRIGHT_CHANNEL=chrome` para Chrome local.

GitHub Actions prepara estos checks y el navegador. La protección de rama y la exigencia de checks deben configurarse manualmente; no se activaron en GitHub.

## Contenido y alcance

Se conservan los 15 descubrimientos, 12 prácticas, textos del catálogo, assets, IDs, índices y slugs. La política de recorrido sigue centralizada. La espera y los indicadores de presencia son orientación de experiencia; no son autorización comercial ni una medida clínica.

El modo beta oculta la oferta de pago, deshabilita la vinculación de correos de compra y conserva los planes existentes. Nuevas cuentas reciben `free_beta` desde la migración. Las decisiones comerciales quedan fuera de esta entrega.

PWA instalable y avisos con la aplicación abierta. No se ofrece arranque frío offline completo, push con la aplicación cerrada ni cobro operativo.

## Privacidad y recuperación

**Mis datos y sesión** diferencia reiniciar recorrido, borrar contenido y eliminar cuenta. Incluye exportación completa, copia disponible en el navegador, revisión de conflictos, recuperación de datos anteriores y salida local o global.

La cuenta requiere identidad validada por Auth y sesión vigente comprobada por `beta_sync_status` antes de abrir la copia privada del navegador. Un JWT reconocido por Auth no basta si su sesión fue revocada. Sin conexión para verificarla, se conserva la copia y se mantiene oculta. Al salir se vacía la memoria y se conservan pendientes por UUID para reautenticarse en la misma cuenta. Las copias del navegador no están cifradas; usar un perfil propio en dispositivos compartidos.

La importación invitada requiere confirmación, permite continuar sin importar, conserva el origen hasta verificar datos y borradores y archiva la fuente en la cuenta. Las claves heredadas no se consumen al abrir registro. Los detalles y límites están en [BETA_ENTREGA.md](./BETA_ENTREGA.md).

## Publicación y reversión

No se desplegó, hizo merge, aplicó SQL ni contrató un servicio. Antes de publicar: staging aislado, pruebas reales de Auth/RLS, restauración de backup, soporte y privacidad definidos y revisión manual de migraciones.

`vercel.json` deshabilita los despliegues automáticos únicamente para `fix/beta-externa-2026-11-17`. Permite respaldar y revisar esta rama en GitHub sin publicar un Preview. La regla no bloquea otras ramas ni un despliegue manual; publicar sigue requiriendo autorización explícita y SQL compatible.

La reversión conserva IndexedDB, recibos, épocas y tombstones. Detener escrituras y publicar una versión compatible o de solo lectura; no restaurar el frontend anterior con sus permisos amplios. Ver el plan completo en [supabase/BETA.md](./supabase/BETA.md).
