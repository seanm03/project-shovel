import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent } from '@testing-library/svelte';

export function fixtureBytes(name: string): Uint8Array {
  const candidates = [
    resolve(process.cwd(), '..', 'fixtures', 'csv', name),
    resolve(process.cwd(), 'fixtures', 'csv', name),
  ];
  const path = candidates.find((candidate) => existsSync(candidate));
  if (!path) {
    throw new Error(`Fixture not found: ${name}`);
  }
  return new Uint8Array(readFileSync(path));
}

export function makeFile(name: string, bytes: Uint8Array): File {
  const copy = bytes.slice().buffer;
  const file = new File([copy], name, { type: 'text/csv' });
  Object.defineProperty(file, 'arrayBuffer', {
    value: () => Promise.resolve(copy.slice(0)),
  });
  return file;
}

export function fixtureFile(name: string, asName: string = name): File {
  return makeFile(asName, fixtureBytes(name));
}

export function textFile(name: string, content: string): File {
  return makeFile(name, new TextEncoder().encode(content));
}

export async function selectFiles(input: HTMLInputElement, files: File[]): Promise<void> {
  Object.defineProperty(input, 'files', {
    value: files,
    configurable: true,
  });
  await fireEvent.change(input);
}

export function byId<T extends HTMLElement>(root: ParentNode, id: string): T {
  const element = root.querySelector(`#${id}`);
  if (!element) {
    throw new Error(`Missing element #${id}`);
  }
  return element as T;
}

export async function setInputValue(input: HTMLInputElement, value: string): Promise<void> {
  await fireEvent.input(input, { target: { value } });
  await fireEvent.change(input, { target: { value } });
}
