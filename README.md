# Visual Source Editor

Visual Source Editor es una extensión de VS Code y Cursor para trabajar sobre tu web local desde la vista previa. Puedes **editar texto estático directamente** y guardar el cambio en el archivo fuente, o **abrir el bloque de código que renderiza el elemento** para hacer un cambio más complejo.

Funciona con HTML y con componentes JSX, TSX y Astro. Si el texto de un componente viene de un JSON, una prop o una traducción, **Open Source** puede llevarte al lugar donde el componente lo usa. Desde ahí puedes seguir la referencia hasta el dato.

## Instalar en VS Code o Cursor

1. Descarga el archivo `.vsix` desde la [última versión en GitHub](https://github.com/landoledesma/visual-source-editor/releases/latest).
2. Abre la paleta en VS Code o Cursor con `Ctrl+Shift+P` (`Cmd+Shift+P` en macOS).
3. Ejecuta **Extensions: Install from VSIX...** y selecciona el archivo.
4. Abre en el editor la carpeta del proyecto web que quieres editar. En VS Code se requiere la versión 1.90 o posterior.

Si ya tienes la extensión instalada, pasa directamente a [Hacer tu primer cambio](#hacer-tu-primer-cambio). Si solo tienes el código de la extensión, sigue [Compilar el instalador](#compilar-el-instalador) para generar el `.vsix`.

## Hacer tu primer cambio

1. Ejecuta **Visual Source Editor: Open Preview** desde la paleta de comandos.
   - **Archivo `.html` o `.htm`**. Elige **Choose an HTML file…** y selecciona el archivo. Si tienes el archivo fuente activo en el editor, también puedes elegirlo por nombre. La extensión arranca el servidor por ti. **Open Static HTML** abre directamente el selector de archivos.
   - **React, Vite, Next.js o Astro**. Inicia el servidor de desarrollo, elige **Connect to a local development server…** y pega la URL local que te mostró la terminal, por ejemplo `http://localhost:5173`.
2. Haz doble clic directamente sobre el texto y escribe el cambio. Si la barra dice **Editing off**, púlsalo para activar la edición.
3. Pulsa `Enter` o haz clic fuera del texto para aplicar el cambio. Por defecto, se guarda en el archivo fuente. Pulsa `Esc` durante la edición para cancelar.

## Encontrar el componente desde la página

Haz un clic sobre el elemento y pulsa **Open Source**. La extensión busca su origen en los archivos del proyecto y selecciona el bloque completo en el editor. Si encuentra varias coincidencias, puedes elegir por archivo y línea.

Estos dos elementos de React o Next.js muestran la diferencia entre ambas acciones.

```tsx
<h1 id="hero-title">Tu primera página</h1>
<p id="hero-description">{copy.hero.description}</p>
```

- En el título, puedes editar `Tu primera página` con doble clic o usar **Open Source** para abrir el `<h1>`.
- En el párrafo, **Open Source** puede abrir el `<p>` que usa `copy.hero.description`. Usa **Go to Definition** (`F12`) sobre `copy` para seguir su referencia cuando el editor pueda resolverla. La extensión busca el elemento visible. La navegación hacia el dato se hace desde el código.

## Controles de la vista previa

- Pasa el cursor por un elemento para resaltarlo. Haz un clic para seleccionarlo y abrir la barra flotante.
- En el texto con elementos anidados, haz doble clic sobre el fragmento exacto que quieres editar.
- Usa **B**, **I**, **U**, tamaño o fuente para ajustar la tipografía. La extensión usa utilidades de Tailwind cuando lo detecta y estilos en línea en los demás casos compatibles.
- **Open Source** está en la barra superior y en la flotante. El comando equivalente es **Visual Source Editor: Open Source for Selected Element**. La selección sirve como contexto para Cursor, Copilot, Codex u otro asistente.
- Alterna **Editing on/off** para interactuar con la página como de costumbre. Usa **Reload** para recargarla.

## Solución de problemas

- **La vista previa no abre**. Si ves `file:///` en la barra de direcciones del navegador integrado, elige **Choose an HTML file…** en **Open Preview** y selecciona ese archivo. Si elegiste **Connect to a local development server…**, verifica que el servidor esté corriendo y que la URL sea de `localhost` o de otra dirección de loopback.
- **La extensión no encuentra el código**. Abre la carpeta del proyecto que sirve la página en esa misma ventana. La búsqueda incluye los archivos del espacio de trabajo aunque no estén abiertos como pestañas, los documentos fuente abiertos y el HTML elegido explícitamente. El directorio de la terminal no determina dónde se busca.
- **Aparecen varias coincidencias**. Elige el archivo y la línea correctos en el selector. Si la búsqueda supera el límite de archivos, puedes ajustar `visualSourceEditor.maxSourceFiles`. El canal de salida **Visual Source Editor** registra las carpetas consultadas, el rango elegido y los errores al enfocar el editor.
- **El texto se ve pero no se puede editar**. Las expresiones, props, estado y contenido de un CMS o traducción requieren revisar el código. Usa **Open Source** cuando se pueda resolver el elemento.

## Alcance y seguridad

La extensión resuelve texto estático en HTML, JSX, TSX, JSX en archivos `.js` y Astro. Busca coincidencias a partir del texto y la estructura que ve en la página. Aplica los cambios mediante `WorkspaceEdit`. La vista previa usa un servidor temporal local e inyecta la interfaz de edición sin agregar configuración al proyecto.

- La edición se aplica automáticamente cuando se identifica una sola coincidencia estática. El texto mezclado con expresiones o componentes puede requerir **Open Source**.
- Se admiten ajustes básicos de tipografía. Los valores complejos de `className` o `style`, el diseño, las animaciones, la edición arbitraria de CSS y el dictado por voz quedan fuera del alcance.
- Usa la extensión en un espacio de trabajo de confianza y abre únicamente proyectos y servidores locales que conozcas. Los scripts de la aplicación y la interfaz de edición se ejecutan en la misma vista previa.
- Algunas páginas con requisitos de autenticación, service workers o políticas de origen cruzado pueden fallar dentro de la vista previa integrada.

## Compilar el instalador

Usa Node.js 22.22.2 o posterior de la rama 22, o 24.15 o posterior. Ejecuta estos comandos desde la carpeta de la extensión.

```sh
npm ci
npm run package
```

Instala el `.vsix` generado con **Extensions: Install from VSIX...**.

## Desarrollar la extensión

Después de ejecutar `npm ci`, abre esta carpeta en VS Code o Cursor. Pulsa `F5` y elige **Run Visual Source Editor**. En la ventana de desarrollo que se abre, abre la carpeta del sitio web que quieres editar.

Ejecuta `npm test` para verificar la edición, cancelación y reversión en el DOM, los rangos de HTML, JSX, TSX y Astro, Unicode, la resolución de código fuente y los servidores locales. La lista de verificación manual de refresco en caliente y `Ctrl+Z` está en `tickets/VSE-001-nested-text-and-open-source.md`.

El identificador `visualSourceEditor.referenceSelectedElement` sigue disponible como alias de compatibilidad. El proxy elimina encabezados que bloquean el iframe únicamente en su respuesta temporal.
