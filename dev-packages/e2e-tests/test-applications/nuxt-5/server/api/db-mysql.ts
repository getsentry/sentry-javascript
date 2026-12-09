import mysql from 'mysql';
import { defineHandler } from 'nitro';

const connection = mysql.createConnection({ user: 'root', password: 'docker' });

export default defineHandler(
  () =>
    new Promise((resolve, reject) => {
      connection.query('SELECT 1 + 1 AS solution', error => {
        if (error) {
          reject(error);
          return;
        }

        resolve({ status: 'ok' });
      });
    }),
);
