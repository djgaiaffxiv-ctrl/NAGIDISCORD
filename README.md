# NAGI DISCORD — multi-sesión

Gadget de escritorio (Electron) para tener **varias cuentas de Discord abiertas a la vez** y recibir un **pop-up** en pantalla cuando te escriben en cualquiera de ellas.

## Cómo funciona
- Cada cuenta es una `<webview>` de `discord.com/app` con su propia **partición persistente** (`persist:nagi-discord-<id>`), así cada sesión guarda su login por separado.
- Todas las cuentas quedan cargadas en segundo plano → captan mensajes aunque no las estés mirando.
- `inject.js` se inyecta en cada sesión y sustituye `window.Notification` para capturar los avisos de Discord y disparar un pop-up nativo (abajo a la derecha). Al pulsarlo, abre la app y salta a esa cuenta.
- Vive en la **bandeja del sistema** (al cerrar se minimiza ahí, no se cierra). Doble clic en el icono para volver a abrir.

## Uso
```
npm install
npm start
```
- **+ Cuenta**: añade una sesión nueva.
- **Clic** en un avatar de la izquierda: cambia de cuenta.
- **Clic derecho** en un avatar: renombrar, recargar, cerrar sesión (limpiar) o eliminar.
- El número rojo sobre cada avatar = mensajes sin leer de esa cuenta.

## Empaquetar instalador
```
npm run dist
```
Genera un instalador NSIS en `dist/`. (Pon `assets/icon.ico` y `assets/icon.png` para el icono.)

---
© 2026 NAGI STUDIOS
