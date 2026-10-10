# Servidor de Autenticación & Listening Parties para Monochrome

Este servidor reemplaza el backend oficial caído (`auth.monochrome.st`) permitiendo que tú y tus amigos puedan:
1. **Iniciar sesión y registrarse** con cualquier usuario o correo sin depender de Google, Discord ni servicios caídos.
2. **Sincronizar música en tiempo real (Listening Parties)** a través de WebSockets (play, pausa, adelantar/atrasar canción, chat y peticiones).

---

## 🚀 Inicio Rápido (Local)

1. Haz doble clic en **`start-party-server.bat`** (o ejecuta `node server.js` en una terminal dentro de esta carpeta).
2. Verás que el servidor inicia en el puerto `3001`:
   * HTTP: `http://localhost:3001/health`
   * WebSocket: `ws://localhost:3001/api/parties/ws`

---

## 🌐 Cómo conectar a tu amigo desde otra casa (Por Internet)

Para que tu amigo en otra casa pueda conectarse a tu servidor, necesitas exponer el puerto `3001` a Internet.

### Opción Recomendada: Cloudflare Quick Tunnel (Gratis y sin registro)

1. En una terminal (PowerShell o CMD), instala Cloudflare Tunnel:
   ```powershell
   winget install Cloudflare.cloudflared
   ```
2. Inicia el túnel apuntando a tu servidor:
   ```powershell
   cloudflared tunnel --url http://localhost:3001
   ```
3. Cloudflare te dará un enlace público temporal con HTTPS, por ejemplo:
   `https://funny-random-name.trycloudflare.com`
4. **Tú y tu amigo configuran ese enlace en Monochrome**:
   * En Monochrome, ve a la sección **Listening Parties** o **Ajustes > Custom Database/Auth**.
   * Pega tu enlace de Cloudflare en el campo de **Auth URL** (ej. `https://funny-random-name.trycloudflare.com`).
   * Guarda y recarga la página.

### Alternativas:
* **Tailscale**: Si ambos instalan Tailscale y están en la misma red privada, tu amigo simplemente usa tu IP de Tailscale: `http://100.x.y.z:3001`.
* **Ngrok**: Ejecutando `ngrok http 3001`.

---

## 👤 Cómo Iniciar Sesión

1. En Monochrome, ve a la pestaña de **Account / Cuenta**.
2. Haz clic en **Sign In / Register** (o Connect with Email).
3. Introduce tu nombre de usuario (ej. `Saul`) y cualquier contraseña (ej. `123456`).
4. Haz clic en **Sign In** (o **Sign Up** si es la primera vez).
5. Tu perfil y avatar se guardarán y estarán listos para las Listening Parties.

---

## 🎧 Crear y Unirse a la Fiesta

1. Ve a **Listening Parties**.
2. Escribe el nombre de tu fiesta y haz clic en **Create Listening Party**.
3. Copia el enlace o código de la sala y pásaselo a tu amigo.
4. Cuando tu amigo entre, su reproductor se sincronizará automáticamente con el tuyo al reproducir canciones.
