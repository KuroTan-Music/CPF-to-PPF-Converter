export function createFolderPicker(ui, api, home) {
  const dialog = ui['folder-picker'];
  const path = ui['folder-picker-path'];
  const search = ui['folder-search'];
  const list = ui['folder-entries'];
  const newFolder = ui['new-folder-form'];
  const name = ui['new-folder-name'];
  const status = ui['folder-picker-status'];
  let directory;
  let labels;
  let busy = false;
  let generation = 0;

  function updateControls() {
    const ready = !!directory && !busy;
    ui['folder-up'].disabled = !ready || directory.parent === directory.path;
    ui['folder-home'].disabled = busy;
    ui['folder-volumes'].disabled = busy;
    ui['folder-go'].disabled = busy;
    ui['folder-select'].disabled = !ready;
    ui['folder-new'].disabled = !ready;
    ui['folder-create'].disabled = !ready;
    search.disabled = !ready;
    for (const button of list.querySelectorAll('button')) button.disabled = !ready;
  }

  function renderFolders() {
    const searchable = value => value.normalize('NFC').toLocaleLowerCase(labels.id);
    const query = searchable(search.value.trim());
    const visible = (directory?.folders ?? [])
      .filter(entry => searchable(entry.name).includes(query))
      .sort((left, right) => left.name.localeCompare(right.name, labels.id, { numeric: true }));
    const items = document.createDocumentFragment();
    for (const entry of visible) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = entry.name;
      button.dir = 'auto';
      button.addEventListener('click', () => void navigate(entry.path));
      item.append(button);
      items.append(item);
    }
    list.replaceChildren(items);
    updateControls();
  }

  async function run(action) {
    if (busy) return;
    const request = ++generation;
    busy = true;
    status.textContent = '';
    updateControls();
    try {
      const actionResult = await action();
      if (request !== generation || !dialog.open) return;
      if (actionResult === null) {
        dialog.close();
        return;
      }
      directory = actionResult;
      path.value = directory.path;
      search.value = '';
      newFolder.hidden = true;
      renderFolders();
    } catch {
      if (request === generation && dialog.open) {
        if (directory) path.value = directory.path;
        status.textContent = labels.folderError;
      }
    } finally {
      if (request === generation) {
        busy = false;
        updateControls();
      }
    }
  }

  function navigate(target, fallback = false) {
    return run(async () => {
      try {
        return await api.folders(target);
      } catch (error) {
        if (!fallback || target === home) throw error;
        return api.folders(home);
      }
    });
  }

  ui['folder-picker-path-form'].addEventListener('submit', event => {
    event.preventDefault();
    const target = path.value.startsWith('~/') ? home + path.value.slice(1) : path.value;
    void navigate(target === '~' ? home : target);
  });
  ui['folder-up'].addEventListener('click', () => void navigate(directory.parent));
  ui['folder-home'].addEventListener('click', () => void navigate(home));
  ui['folder-volumes'].addEventListener('click', () => void navigate('/Volumes'));
  search.addEventListener('input', renderFolders);
  ui['folder-new'].addEventListener('click', () => {
    newFolder.hidden = false;
    name.value = '';
    name.focus();
  });
  ui['folder-cancel-new'].addEventListener('click', () => {
    newFolder.hidden = true;
    ui['folder-new'].focus();
  });
  newFolder.addEventListener('submit', event => {
    event.preventDefault();
    void run(async () => api.folders(await api.createFolder(directory.path, name.value)));
  });
  ui['folder-select'].addEventListener('click', () => {
    void run(async () => {
      await api.selectFolder(directory.path);
      return null;
    });
  });
  ui['folder-cancel'].addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    generation++;
    busy = false;
  });

  return {
    translate(translations) {
      labels = translations;
      ui['folder-picker-title'].textContent = labels.chooseOutput;
      ui['folder-select'].textContent = labels.output;
      ui['folder-new'].textContent = ui['folder-create'].textContent = labels.newFolder;
      ui['folder-cancel'].textContent = ui['folder-cancel-new'].textContent = labels.cancelBatch;
      path.setAttribute('aria-label', labels.output);
      name.setAttribute('aria-label', labels.newFolder);
      search.placeholder = labels.folderSearch;
      search.setAttribute('aria-label', labels.folderSearch);
      for (const [id, label] of [['folder-home', labels.homeFolder], ['folder-up', labels.parentFolder], ['folder-go', labels.browse]]) {
        ui[id].title = label;
        ui[id].setAttribute('aria-label', label);
      }
    },
    open(destination) {
      if (dialog.open) return;
      directory = undefined;
      list.replaceChildren();
      path.value = destination || home;
      search.value = '';
      newFolder.hidden = true;
      dialog.showModal();
      path.focus();
      void navigate(path.value, true);
    },
  };
}
