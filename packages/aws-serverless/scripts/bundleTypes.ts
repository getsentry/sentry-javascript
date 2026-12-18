/* eslint-disable no-console */
import * as path from 'node:path';
import { bundleTypes } from './vendorTypes';

console.log(`Bundled ${bundleTypes(path.resolve('build/npm/types'), path.resolve('..'))} declaration files.`);
