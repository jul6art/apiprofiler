import { BASE } from './api.ts';
import { renderList } from './list.ts';
import { renderProfile } from './profile.ts';

const root = document.body;
const path = location.pathname.startsWith(BASE)
  ? location.pathname.slice(BASE.length)
  : location.pathname;
const token = /^\/([0-9a-z]{14})\/?$/.exec(path)?.[1];

if (token === undefined) renderList(root);
else void renderProfile(root, token);
