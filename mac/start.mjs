import { launch } from './main.mjs';
import { app } from 'electron';

void launch().catch(error => {
  console.error(error);
  app.exit(1);
});
