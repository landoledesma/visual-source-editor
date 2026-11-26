export interface ElementDescriptor {
  tag: string;
  text: string;
  classes: string;
  id?: string;
  parentText: string;
  previousSiblingText?: string;
  nextSiblingText?: string;
  domPath?: string;
  parentTag?: string;
  parentClasses?: string;
  /** The clicked non-empty direct Text node, before any temporary runtime wrapper. */
  textNode?: {
    index: number;
    text: string;
    previousText: string;
    nextText: string;
  };
}

export type TypographyAction =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'fontSize'
  | 'fontFamily';

export interface ClientReadyMessage {
  type: 'ready';
}

export interface ElementSelectedMessage {
  type: 'elementSelected';
  element: ElementDescriptor;
}

export interface TextChangedMessage {
  type: 'textChanged';
  requestId: string;
  element: ElementDescriptor;
  oldText: string;
  newText: string;
}

export interface TypographyChangedMessage {
  type: 'typographyChanged';
  requestId: string;
  element: ElementDescriptor;
  action: TypographyAction;
  value: string | boolean;
}

export interface ReferenceSelectedMessage {
  type: 'referenceSelected';
  element: ElementDescriptor;
}

export interface ShellCommandMessage {
  type: 'shellCommand';
  command: 'reload' | 'toggleEditMode' | 'reference';
}

export type ClientMessage =
  | ClientReadyMessage
  | ElementSelectedMessage
  | TextChangedMessage
  | TypographyChangedMessage
  | ReferenceSelectedMessage
  | ShellCommandMessage;

export type HostMessage =
  | { type: 'setEditMode'; enabled: boolean }
  | { type: 'reload' }
  | { type: 'operationResult'; requestId: string; success: boolean; message: string }
  | { type: 'status'; message: string; tone?: 'info' | 'success' | 'warning' | 'error' };
