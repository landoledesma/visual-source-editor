(() => {
  'use strict';

  if (window.__visualSourceEditorLoaded) {
    return;
  }
  window.__visualSourceEditorLoaded = true;

  const RUNTIME_SOURCE = 'visual-source-editor-runtime';
  const HOST_SOURCE = 'visual-source-editor-host';
  const IGNORED_TAGS = new Set([
    'HTML',
    'BODY',
    'SCRIPT',
    'STYLE',
    'LINK',
    'META',
    'HEAD',
    'NOSCRIPT',
    'IFRAME',
    'SVG',
    'PATH',
  ]);

  const state = {
    editMode: true,
    hovered: null,
    selected: null,
    editing: null,
    pending: new Map(),
    toastTimer: null,
    animationFrame: null,
  };

  function post(payload) {
    window.parent.postMessage({ source: RUNTIME_SOURCE, payload }, '*');
  }

  function requestId() {
    return `vse-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  }

  function normalizedText(value) {
    return String(value || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function visibleText(element) {
    return normalizedText(element?.innerText || element?.textContent || '');
  }

  function classText(element) {
    if (!element) {
      return '';
    }
    if (typeof element.className === 'string') {
      return element.className;
    }
    return element.getAttribute('class') || '';
  }

  function siblingText(element, direction) {
    let sibling = direction < 0 ? element.previousElementSibling : element.nextElementSibling;
    while (sibling) {
      const text = visibleText(sibling);
      if (text) {
        return text.slice(0, 240);
      }
      sibling = direction < 0 ? sibling.previousElementSibling : sibling.nextElementSibling;
    }
    return '';
  }

  function domPath(element) {
    const parts = [];
    let current = element;
    while (current && current.nodeType === Node.ELEMENT_NODE && current !== document.body) {
      let part = current.tagName.toLocaleLowerCase();
      if (current.id) {
        part += `#${current.id}`;
        parts.unshift(part);
        break;
      }
      const siblings = current.parentElement
        ? [...current.parentElement.children].filter((item) => item.tagName === current.tagName)
        : [];
      if (siblings.length > 1) {
        part += `:nth-of-type(${siblings.indexOf(current) + 1})`;
      }
      parts.unshift(part);
      current = current.parentElement;
    }
    return parts.join(' > ');
  }

  function describe(element, textOverride) {
    return {
      tag: element.tagName.toLocaleLowerCase(),
      text: textOverride === undefined ? visibleText(element) : normalizedText(textOverride),
      classes: classText(element),
      id: element.id || undefined,
      parentText: visibleText(element.parentElement).slice(0, 500),
      parentTag: element.parentElement?.tagName.toLocaleLowerCase(),
      parentClasses: classText(element.parentElement),
      previousSiblingText: siblingText(element, -1),
      nextSiblingText: siblingText(element, 1),
      domPath: domPath(element),
    };
  }

  function createUiElement(tag, className) {
    const element = document.createElement(tag);
    element.className = className;
    element.setAttribute('data-vse-ui', 'true');
    return element;
  }

  const hoverOutline = createUiElement('div', 'vse-outline vse-outline--hover');
  const selectedOutline = createUiElement('div', 'vse-outline vse-outline--selected');
  const elementTag = createUiElement('div', 'vse-tag');
  const toolbar = createUiElement('div', 'vse-toolbar');
  const toast = createUiElement('div', 'vse-toast');

  const fontSelect = document.createElement('select');
  fontSelect.setAttribute('aria-label', 'Font family');
  [
    ['', 'Font'],
    ['system-ui', 'System'],
    ['Arial', 'Arial'],
    ['Georgia', 'Georgia'],
    ['Times New Roman', 'Times'],
    ['Verdana', 'Verdana'],
    ['monospace', 'Mono'],
  ].forEach(([value, label]) => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    fontSelect.append(option);
  });

  function toolbarButton(label, title, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.title = title;
    button.dataset.action = action;
    button.setAttribute('aria-pressed', 'false');
    return button;
  }

  const boldButton = toolbarButton('B', 'Bold', 'bold');
  boldButton.style.fontWeight = '700';
  const italicButton = toolbarButton('I', 'Italic', 'italic');
  italicButton.style.fontStyle = 'italic';
  const underlineButton = toolbarButton('U', 'Underline', 'underline');
  underlineButton.style.textDecoration = 'underline';
  const sizeWrap = createUiElement('label', 'vse-size-wrap');
  const sizeInput = document.createElement('input');
  sizeInput.type = 'number';
  sizeInput.min = '6';
  sizeInput.max = '240';
  sizeInput.step = '1';
  sizeInput.setAttribute('aria-label', 'Font size in pixels');
  const pixels = document.createElement('span');
  pixels.textContent = 'px';
  sizeWrap.append(sizeInput, pixels);
  const separator = createUiElement('div', 'vse-separator');
  const referenceButton = toolbarButton('Open Source', 'Open and select the complete source element', 'reference');
  referenceButton.classList.add('vse-reference');
  toolbar.append(
    fontSelect,
    separator,
    boldButton,
    italicButton,
    underlineButton,
    sizeWrap,
    referenceButton,
  );

  function attachUi() {
    const root = document.body || document.documentElement;
    if (!hoverOutline.isConnected) {
      root.append(hoverOutline, selectedOutline, elementTag, toolbar, toast);
    }
  }

  function isIgnored(element) {
    return (
      !(element instanceof HTMLElement) ||
      Boolean(element.closest('[data-vse-ui]')) ||
      IGNORED_TAGS.has(element.tagName) ||
      element.isContentEditable
    );
  }

  function setRect(overlay, element) {
    if (!element?.isConnected) {
      overlay.style.display = 'none';
      return null;
    }
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      overlay.style.display = 'none';
      return null;
    }
    overlay.style.display = 'block';
    overlay.style.left = `${Math.max(0, rect.left)}px`;
    overlay.style.top = `${Math.max(0, rect.top)}px`;
    overlay.style.width = `${rect.width}px`;
    overlay.style.height = `${rect.height}px`;
    return rect;
  }

  function positionToolbar(rect) {
    if (!rect || !state.selected || !state.editMode) {
      toolbar.style.display = 'none';
      return;
    }
    toolbar.style.display = 'flex';
    const width = toolbar.offsetWidth || 330;
    const height = toolbar.offsetHeight || 40;
    const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
    const preferredTop = rect.top - height - 9;
    const top = preferredTop >= 8
      ? preferredTop
      : Math.min(window.innerHeight - height - 8, rect.bottom + 9);
    toolbar.style.left = `${left}px`;
    toolbar.style.top = `${Math.max(8, top)}px`;
  }

  function renderOverlays() {
    state.animationFrame = null;
    attachUi();
    if (!state.editMode) {
      hoverOutline.style.display = 'none';
      selectedOutline.style.display = 'none';
      elementTag.style.display = 'none';
      toolbar.style.display = 'none';
      return;
    }

    if (state.selected && !state.selected.isConnected) {
      state.selected = null;
    }
    if (state.hovered && !state.hovered.isConnected) {
      state.hovered = null;
    }

    setRect(hoverOutline, state.hovered && state.hovered !== state.selected ? state.hovered : null);
    const selectedRect = setRect(selectedOutline, state.selected);
    if (selectedRect && state.selected) {
      elementTag.style.display = 'block';
      elementTag.textContent = state.selected.tagName.toLocaleLowerCase();
      const tagHeight = elementTag.offsetHeight || 20;
      elementTag.style.left = `${Math.max(0, selectedRect.left)}px`;
      elementTag.style.top = `${Math.max(0, selectedRect.top - tagHeight)}px`;
    } else {
      elementTag.style.display = 'none';
    }
    positionToolbar(selectedRect);
  }

  function scheduleRender() {
    if (state.animationFrame === null) {
      state.animationFrame = window.requestAnimationFrame(renderOverlays);
    }
  }

  function syncToolbar() {
    if (!state.selected?.isConnected) {
      return;
    }
    const computed = getComputedStyle(state.selected);
    const numericWeight = Number.parseInt(computed.fontWeight, 10);
    boldButton.setAttribute(
      'aria-pressed',
      String(computed.fontWeight === 'bold' || (!Number.isNaN(numericWeight) && numericWeight >= 600)),
    );
    italicButton.setAttribute('aria-pressed', String(computed.fontStyle === 'italic'));
    underlineButton.setAttribute(
      'aria-pressed',
      String(computed.textDecorationLine.split(/\s+/).includes('underline')),
    );
    sizeInput.value = String(Math.round(Number.parseFloat(computed.fontSize) * 10) / 10 || '');
    const family = computed.fontFamily.split(',')[0].replace(/["']/g, '').trim();
    fontSelect.value = [...fontSelect.options].some((option) => option.value === family) ? family : '';
  }

  function selectElement(element) {
    if (isIgnored(element)) {
      return;
    }
    state.selected = element;
    syncToolbar();
    scheduleRender();
    post({ type: 'elementSelected', element: describe(element) });
  }

  function showToast(message, tone = 'info') {
    attachUi();
    toast.textContent = message;
    toast.dataset.tone = tone;
    toast.dataset.visible = 'true';
    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
    }
    state.toastTimer = setTimeout(() => {
      toast.dataset.visible = 'false';
      state.toastTimer = null;
    }, tone === 'error' ? 5200 : 3000);
  }

  function directTextNodes(element) {
    return [...element.childNodes].filter((node) =>
      node.nodeType === Node.TEXT_NODE && normalizedText(node.data));
  }

  function neighboringText(node, direction) {
    let sibling = direction < 0 ? node.previousSibling : node.nextSibling;
    while (sibling) {
      const text = sibling.nodeType === Node.TEXT_NODE
        ? normalizedText(sibling.data)
        : sibling.nodeType === Node.ELEMENT_NODE ? visibleText(sibling) : '';
      if (text) return text;
      sibling = direction < 0 ? sibling.previousSibling : sibling.nextSibling;
    }
    return '';
  }

  function textAtPoint(event) {
    let node;
    if (document.caretPositionFromPoint) {
      node = document.caretPositionFromPoint(event.clientX, event.clientY)?.offsetNode;
    }
    if (!node && document.caretRangeFromPoint) {
      node = document.caretRangeFromPoint(event.clientX, event.clientY)?.startContainer;
    }
    // A caret can land next to a neighbouring element. Never edit outside the hit target.
    if (node?.nodeType === Node.TEXT_NODE && event.target.contains(node) && normalizedText(node.data)) {
      return node;
    }
    // Legacy engines can safely support a single direct text node in a leaf element.
    if (!document.caretPositionFromPoint && !document.caretRangeFromPoint && !event.target.children.length) {
      const nodes = directTextNodes(event.target);
      if (nodes.length === 1) return nodes[0];
    }
    return null;
  }

  function beginEditing(node) {
    const element = node?.parentElement;
    if (!element || isIgnored(element) || element.closest('input, textarea, select, option, canvas')) {
      showToast('This text cannot be edited inline. Use Open Source to inspect its structure.', 'warning');
      return;
    }
    if ([...state.pending.values()].some((pending) => pending.element === element)) {
      showToast('Wait for the current source edit to finish.', 'info');
      return;
    }
    if (state.editing) finishEditing(true);
    const descriptor = describe(element);
    descriptor.textNode = {
      index: directTextNodes(element).indexOf(node),
      text: normalizedText(node.data),
      previousText: neighboringText(node, -1),
      nextText: neighboringText(node, 1),
    };
    const wrapper = document.createElement('span');
    wrapper.setAttribute('contenteditable', 'plaintext-only');
    wrapper.setAttribute('data-vse-editing', 'true');
    // Avoid changing the framework-owned Text node identity or any sibling elements.
    state.editing = { element, node, wrapper, descriptor, originalText: node.data };
    node.replaceWith(wrapper);
    wrapper.append(node);
    selectElement(element);
    post({ type: 'elementSelected', element: descriptor });
    wrapper.focus({ preventScroll: true });
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(wrapper);
    selection?.removeAllRanges();
    selection?.addRange(range);
    scheduleRender();
  }

  function finishEditing(commit) {
    const edit = state.editing;
    if (!edit) {
      return;
    }
    state.editing = null;
    const { element, node, wrapper, originalText, descriptor } = edit;
    const newText = normalizedText(wrapper.textContent);
    const changed = normalizedText(originalText) !== newText;
    // HMR may have replaced the target while it was being edited.
    const attached = element.isConnected && wrapper.parentNode === element;
    const accepted = commit && attached && changed;
    const leading = originalText.match(/^\s*/)[0];
    const trailing = originalText.match(/\s*$/)[0];
    node.data = accepted ? `${leading}${newText}${trailing}` : originalText;
    wrapper.replaceWith(node);
    if (!accepted) {
      if (commit && !attached) showToast('The preview changed during editing. Select the text again.', 'warning');
      if (element.isConnected) post({ type: 'elementSelected', element: describe(element) });
      scheduleRender();
      return;
    }

    const id = requestId();
    const optimisticText = node.data;
    state.pending.set(id, {
      element,
      revert: () => {
        if (node.parentNode === element && node.isConnected && node.data === optimisticText) {
          node.data = originalText;
        }
      },
    });
    post({
      type: 'textChanged',
      requestId: id,
      element: descriptor,
      oldText: normalizedText(originalText),
      newText,
    });
    showToast('Resolving source…');
    scheduleRender();
  }

  function optimisticTypography(action, value, apply, revert) {
    if (!state.selected) {
      return;
    }
    const element = state.selected;
    apply();
    syncToolbar();
    scheduleRender();
    const id = requestId();
    state.pending.set(id, { revert });
    post({
      type: 'typographyChanged',
      requestId: id,
      element: describe(element),
      action,
      value,
    });
    showToast('Updating typography…');
  }

  function toggleBooleanTypography(action) {
    const element = state.selected;
    if (!element) {
      return;
    }
    const computed = getComputedStyle(element);
    let active;
    let property;
    let enabledValue;
    let disabledValue;
    if (action === 'bold') {
      const weight = Number.parseInt(computed.fontWeight, 10);
      active = computed.fontWeight === 'bold' || (!Number.isNaN(weight) && weight >= 600);
      property = 'fontWeight';
      enabledValue = '700';
      disabledValue = '400';
    } else if (action === 'italic') {
      active = computed.fontStyle === 'italic';
      property = 'fontStyle';
      enabledValue = 'italic';
      disabledValue = 'normal';
    } else {
      active = computed.textDecorationLine.split(/\s+/).includes('underline');
      property = 'textDecoration';
      enabledValue = 'underline';
      disabledValue = 'none';
    }
    const previous = element.style[property];
    const next = !active;
    optimisticTypography(
      action,
      next,
      () => {
        element.style[property] = next ? enabledValue : disabledValue;
      },
      () => {
        element.style[property] = previous;
      },
    );
  }

  document.addEventListener(
    'mouseover',
    (event) => {
      if (!state.editMode || state.editing) {
        return;
      }
      const element = event.target;
      if (!isIgnored(element)) {
        state.hovered = element;
        scheduleRender();
      }
    },
    true,
  );

  document.addEventListener(
    'mouseout',
    (event) => {
      if (event.target === state.hovered) {
        state.hovered = null;
        scheduleRender();
      }
    },
    true,
  );

  document.addEventListener(
    'click',
    (event) => {
      if (!state.editMode || state.editing) {
        return;
      }
      const element = event.target;
      if (isIgnored(element)) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      selectElement(element);
    },
    true,
  );

  document.addEventListener(
    'dblclick',
    (event) => {
      if (!state.editMode) {
        return;
      }
      const element = event.target;
      if (isIgnored(element)) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      selectElement(element);
      beginEditing(textAtPoint(event));
    },
    true,
  );

  document.addEventListener(
    'keydown',
    (event) => {
      if (!state.editing) {
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        finishEditing(false);
      } else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        event.stopImmediatePropagation();
        finishEditing(true);
      }
    },
    true,
  );

  document.addEventListener(
    'focusout',
    (event) => {
      if (state.editing && event.target === state.editing.wrapper) {
        const edit = state.editing;
        queueMicrotask(() => {
          if (state.editing === edit && document.activeElement !== edit.wrapper) {
            finishEditing(true);
          }
        });
      }
    },
    true,
  );

  toolbar.addEventListener('mousedown', (event) => event.stopPropagation());
  boldButton.addEventListener('click', () => toggleBooleanTypography('bold'));
  italicButton.addEventListener('click', () => toggleBooleanTypography('italic'));
  underlineButton.addEventListener('click', () => toggleBooleanTypography('underline'));
  referenceButton.addEventListener('click', () => {
    if (state.selected) {
      const pending = [...state.pending.values()].some((item) => item.element === state.selected);
      // The host already holds the source descriptor from before a pending edit.
      if (pending) post({ type: 'shellCommand', command: 'reference' });
      else post({ type: 'referenceSelected', element: describe(state.selected) });
    }
  });

  fontSelect.addEventListener('change', () => {
    const element = state.selected;
    const value = fontSelect.value;
    if (!element || !value) {
      return;
    }
    const previous = element.style.fontFamily;
    optimisticTypography(
      'fontFamily',
      value,
      () => {
        element.style.fontFamily = value;
      },
      () => {
        element.style.fontFamily = previous;
      },
    );
  });

  function commitSize() {
    const element = state.selected;
    const numericValue = Number.parseFloat(sizeInput.value);
    if (!element || !Number.isFinite(numericValue) || numericValue < 6 || numericValue > 240) {
      syncToolbar();
      return;
    }
    const value = `${numericValue}px`;
    const previous = element.style.fontSize;
    optimisticTypography(
      'fontSize',
      value,
      () => {
        element.style.fontSize = value;
      },
      () => {
        element.style.fontSize = previous;
      },
    );
  }
  sizeInput.addEventListener('change', commitSize);
  sizeInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitSize();
    }
  });

  window.addEventListener('scroll', scheduleRender, true);
  window.addEventListener('resize', scheduleRender);
  new MutationObserver((records) => {
    const pageChanged = records.some((record) => {
      const target = record.target;
      return !(target instanceof Element) || !target.closest('[data-vse-ui]');
    });
    if (pageChanged) {
      scheduleRender();
    }
  }).observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
  });

  window.addEventListener('message', (event) => {
    if (event.data?.source !== HOST_SOURCE) {
      return;
    }
    const payload = event.data.payload;
    if (payload?.type === 'setEditMode') {
      state.editMode = Boolean(payload.enabled);
      if (!state.editMode && state.editing) {
        finishEditing(false);
      }
      scheduleRender();
      showToast(state.editMode ? 'Edit mode enabled' : 'Edit mode disabled');
    } else if (payload?.type === 'reload') {
      window.location.reload();
    } else if (payload?.type === 'operationResult') {
      const pending = state.pending.get(payload.requestId);
      state.pending.delete(payload.requestId);
      if (!payload.success) {
        pending?.revert?.();
      }
      if (state.selected?.isConnected) post({ type: 'elementSelected', element: describe(state.selected) });
      syncToolbar();
      scheduleRender();
      showToast(payload.message, payload.success ? 'success' : 'error');
    } else if (payload?.type === 'status') {
      showToast(payload.message, payload.tone || 'info');
    }
  });

  attachUi();
  scheduleRender();
  post({ type: 'ready' });
})();
