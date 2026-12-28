// The Node entry reads the local template. The build embeds the HTML in the standalone Worker.
import {readFile} from 'node:fs/promises';
export const setup=await readFile(new URL('./setup.html',import.meta.url),'utf8');
