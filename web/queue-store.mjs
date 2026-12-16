const storeName = 'files';

export function openQueue() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('cpf-converter-queue', 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { autoIncrement: true });
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error('The file list database is blocked.'));
    };
    request.onsuccess = () => {
      const database = request.result;
      if (blocked) {
        database.close();
        return;
      }
      database.onversionchange = () => database.close();
      resolve(database);
    };
  });
}

async function transaction(database, mode, operation) {
  const tx = database.transaction(storeName, mode);
  const completed = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error ?? new Error('The file list update was cancelled.'));
  });
  let result;
  try {
    result = operation(tx.objectStore(storeName));
  } catch (error) {
    tx.abort();
    await completed.catch(() => {});
    throw error;
  }
  await completed;
  return result();
}

export function loadFiles(database) {
  return transaction(database, 'readonly', store => {
    const keys = store.getAllKeys();
    const records = store.getAll();
    return () => records.result.map(({ name, blob, lastModified }, index) => ({
      id: keys.result[index],
      file: new File([blob], name, { lastModified, type: blob.type }),
    }));
  });
}

export function saveFiles(database, files) {
  return transaction(database, 'readwrite', store => {
    const saved = files.map(file => store.add({
      name: file.name,
      lastModified: file.lastModified,
      blob: file.slice(0, file.size, file.type),
    }));
    return () => saved.map(request => request.result);
  });
}

export function deleteFiles(database, ids) {
  return transaction(database, 'readwrite', store => {
    for (const id of ids) store.delete(id);
    return () => undefined;
  });
}

export function clearFiles(database) {
  return transaction(database, 'readwrite', store => {
    store.clear();
    return () => undefined;
  });
}
