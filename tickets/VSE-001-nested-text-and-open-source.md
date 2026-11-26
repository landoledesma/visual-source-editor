# VSE-001 — Editar texto anidado y abrir el bloque fuente

- **Estado:** Implementado en 0.1.1; validación automatizada completa, prueba manual del host pendiente
- **Prioridad:** Alta
- **Tipo:** Corrección + mejora de experiencia
- **Área:** Runtime visual, resolución de source y navegación al editor

## Contexto

Actualmente el editor inline sólo permite editar elementos sin elementos hijos. Esto bloquea estructuras comunes como:

```tsx
<h1>
  Tu negocio ya tiene los datos.
  <span className="block">Ahora dale inteligencia.</span>
</h1>
```

Aunque la primera frase es texto JSX estático y puede resolverse con seguridad, el runtime rechaza la edición porque el `<h1>` también contiene un `<span>`.

Además, cuando un elemento no puede editarse visualmente, el usuario necesita una acción evidente que lo lleve al archivo y bloque exactos para entender o modificar su estructura.

## Problema 1 — Edición de nodos de texto directos

La validación actual considera editable un elemento únicamente cuando `element.children.length === 0`. Esa regla es demasiado restrictiva.

El editor debe distinguir entre:

- el nodo de texto directo `Tu negocio ya tiene los datos.`;
- el elemento hijo `<span>` y su propio texto;
- contenido realmente dinámico como `{title}`.

## Comportamiento esperado

- Doble clic sobre `Tu negocio ya tiene los datos.` edita únicamente ese nodo de texto.
- Doble clic sobre `Ahora dale inteligencia.` edita únicamente el contenido del `<span>`.
- La estructura, clases y estilos del `<h1>` y del `<span>` permanecen intactos.
- `Enter` o blur guarda el cambio mediante `WorkspaceEdit`.
- `Escape` restaura el texto anterior.
- Si el contenido proviene de una expresión dinámica, no se modifica automáticamente.

## Problema 2 — Acción visible “Open Source”

La extensión ya tiene la base técnica de **Reference**, pero su propósito no es suficientemente evidente y debe funcionar incluso cuando la edición inline no está soportada.

Agregar o renombrar la acción contextual como:

```text
[Open Source]
```

Al ejecutarla debe:

1. resolver el archivo fuente del elemento seleccionado;
2. abrir ese archivo en el editor;
3. llevar el cursor al bloque correspondiente;
4. seleccionar el elemento completo, por ejemplo:

```tsx
<h1>
  <span className="block">Tu negocio ya tiene los datos.</span>
  <span>Ahora dale inteligencia.</span>
</h1>
```

5. mantener el bloque seleccionado para usarlo como contexto con Cursor, Copilot, Codex u otro agente.

La acción debe estar disponible desde:

- la toolbar flotante después de seleccionar un elemento;
- la barra superior del preview;
- `Visual Editor: Open Source for Selected Element` en la paleta de comandos.

Si existen varios candidatos, debe mostrar una lista con archivo, línea y contexto. Nunca debe abrir automáticamente un candidato ambiguo.

## Problema 3 — El elemento se selecciona, pero Reference no navega

Comportamiento observado durante la prueba manual:

- el elemento muestra correctamente el borde morado;
- por tanto, la selección visual del runtime sí funciona;
- al pulsar **Reference**, puede aparecer `Unable to resolve the selected element safely`;
- después de abrir archivos fuente manualmente, la acción puede no llevar al usuario a ningún bloque visible.

Esto debe investigarse como un fallo independiente de la selección visual. Abrir previamente el archivo en una pestaña no debe ser requisito para resolverlo.

Se debe revisar todo el flujo:

```text
selección en preview
→ mensaje elementSelected
→ workspace/source scope
→ resolveElement
→ SourceCandidate.elementRange
→ showTextDocument
→ foco, reveal y selección visible
```

La extensión debe distinguir claramente entre estos casos:

- el repositorio correcto está abierto como carpeta o workspace;
- sólo hay archivos sueltos abiertos;
- el preview pertenece a un proyecto diferente del workspace actual;
- el elemento se resolvió, pero VS Code/Cursor no enfocó o reveló el rango;
- la resolución es realmente ambigua o inexistente.

Ante un workspace incorrecto, el mensaje debe ser accionable, por ejemplo:

```text
Source not found in the current workspace.
Open the project folder that owns this preview and try again.
```

No debe usar el mismo mensaje genérico para un workspace incorrecto, una ambigüedad y un fallo de navegación.

## Propuesta técnica

### Selección del nodo de texto

- En doble clic, usar `document.caretPositionFromPoint()` o `document.caretRangeFromPoint()` para identificar el nodo de texto bajo el puntero.
- Si es un nodo de texto directo dentro de un elemento con hijos, editar sólo ese segmento mediante un wrapper temporal `contenteditable` o una estrategia basada en `Range`.
- El wrapper debe existir únicamente en runtime y retirarse al guardar o cancelar.
- Enviar al resolver información adicional como:
  - `parentTag`;
  - `parentClasses`;
  - índice del nodo de texto directo;
  - texto anterior y posterior;
  - ruta DOM del padre.

### Navegación al source

- Reutilizar `SourceCandidate.elementRange`, que ya representa el rango completo del elemento.
- Reutilizar el comando existente `visualSourceEditor.referenceSelectedElement`, conservándolo como alias para compatibilidad.
- Presentar **Open Source** como nombre visible orientado al usuario.
- Permitir resolver por texto estático y, para contenido dinámico, por combinación segura de tag, id, clases y contexto estructural.
- Buscar en todos los archivos fuente del workspace aunque no estén abiertos en pestañas.
- Considerar documentos fuente abiertos como fallback seguro cuando no pertenecen al workspace actual.
- Registrar el elemento recibido, los roots inspeccionados, el resultado de resolución y el rango elegido en el canal de salida de la extensión.
- Aplicar el rango como parte de `showTextDocument` y enfocar explícitamente el grupo donde se abrió.
- Si el archivo ya está abierto, enfocarlo, desplazarlo al rango y mostrar una selección visible igualmente.
- Mostrar un error específico cuando el source pertenece a una carpeta que no está abierta como workspace.

## Criterios de aceptación

- [x] El primer texto directo del ejemplo puede editarse sin envolverlo permanentemente en un `<span>`.
- [x] El texto del `<span>` puede editarse por separado.
- [x] Editar una frase no cambia ni elimina el otro nodo ni sus clases.
- [ ] El archivo TSX cambia y HMR actualiza el preview.
- [ ] `Ctrl+Z` revierte el cambio desde VS Code/Cursor.
- [x] **Open Source** abre el archivo correcto y selecciona el `<h1>` completo.
- [x] **Open Source** sigue disponible cuando la edición inline está bloqueada.
- [x] La navegación funciona aunque el archivo fuente no estuviera abierto previamente.
- [x] La navegación funciona si el archivo ya estaba abierto y fuera del viewport.
- [x] El borde morado seguido de **Open Source** produce navegación visible o un diagnóstico accionable; nunca falla silenciosamente.
- [x] El resolver busca dentro de la carpeta/workspace abierto, no depende del directorio actual de la terminal.
- [x] Si el preview y el workspace pertenecen a carpetas diferentes, la extensión explica cómo abrir la carpeta correcta.
- [x] Existen pruebas del flujo completo `elementSelected → resolveElement → showTextDocument`.
- [x] Los casos ambiguos requieren selección explícita del usuario.
- [x] El contenido dinámico no se convierte accidentalmente en texto estático.
- [x] Hay pruebas para HTML, JSX/TSX y Astro con texto directo mezclado con elementos hijos.

## Evidencia y prueba manual

- `src/test/runtime.test.ts`: DOM con jsdom, selección por caret, Enter, blur, Escape, rollback, hijos conservados y cambios del DOM durante la edición.
- `src/test/hostFlow.test.ts`: extensión y provider reales con API de VS Code simulada; mensajes, comandos, búsqueda, selección/reveal, errores de foco, ambigüedad, documentos externos, WorkspaceEdit y guardado.
- `src/test/resolvers.test.ts`: rangos de parsers, incluidas posiciones UTF-8 de Astro convertidas a UTF-16 con acentos y emojis.
- La navegación/foco se verificó en el límite de la API, no en una ventana real de VS Code/Cursor. Los checkboxes anteriores reflejan cobertura automatizada. HMR y Ctrl+Z requieren la siguiente prueba del host.

1. Instalar `visual-source-editor-0.1.1.vsix`, abrir la carpeta del proyecto y ejecutar su servidor de desarrollo.
2. En Open Preview, editar cada frase del ejemplo por separado, guardar con Enter y blur y confirmar la actualización del preview y la conservación del span/clases. Cancelar otra edición con Escape.
3. Abrir el archivo fuente y usar Ctrl+Z; comprobar que el texto y el preview vuelvan al estado anterior.
4. Cerrar la pestaña fuente, seleccionar el h1 y usar Open Source desde ambas toolbars y la paleta. Repetir con la pestaña abierta y desplazada a otra zona. Comprobar foco y selección completa persistente.
5. Probar `{title}`, duplicados y un workspace ajeno. Comprobar ausencia de ediciones dinámicas, picker explícito y diagnóstico accionable. Revisar el canal Visual Source Editor.

Una URL localhost no permite conocer por sí sola la carpeta propietaria. Si no hay coincidencia, el diagnóstico explica el alcance inspeccionado y cómo abrir el proyecto correcto; no afirma haber identificado otra carpeta.

## Fuera de alcance

- Edición de SVG o canvas.
- Reestructuración visual de componentes.
- Drag and drop.
- Modificación automática de expresiones, props, estado, API, CMS o traducciones.
