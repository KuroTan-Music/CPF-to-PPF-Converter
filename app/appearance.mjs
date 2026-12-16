const modes = ['system', 'light', 'dark'];
const svgNamespace = 'http://www.w3.org/2000/svg';

function icon(geometry, className) {
  const svg = document.createElementNS(svgNamespace, 'svg');
  const path = document.createElementNS(svgNamespace, 'path');
  svg.setAttribute('class', className);
  svg.setAttribute('viewBox', '0 0 22 22');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', geometry);
  svg.append(path);
  return svg;
}

export function createAppearancePicker(container, configuration, initial, onChange) {
  let mode = modes.includes(initial) ? initial : 'system';
  let labels;
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.id = 'theme';
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', 'theme-options');
  const currentIcon = icon(configuration.icons[mode], 'appearance-icon');
  trigger.append(currentIcon, icon(configuration.icons.chevron, 'appearance-chevron'));

  const menu = document.createElement('div');
  menu.id = 'theme-options';
  menu.className = 'appearance-options';
  menu.setAttribute('role', 'group');
  menu.hidden = true;
  const choices = modes.map(value => {
    const choice = document.createElement('button');
    choice.type = 'button';
    choice.dataset.mode = value;
    choice.append(icon(configuration.icons[value], 'appearance-icon'));
    const tooltip = document.createElement('span');
    tooltip.className = 'appearance-tooltip';
    tooltip.setAttribute('aria-hidden', 'true');
    choice.append(tooltip);
    choice.addEventListener('click', () => {
      mode = value;
      updateLabels(labels);
      close(true);
      onChange(mode);
    });
    menu.append(choice);
    return choice;
  });
  container.append(trigger, menu);

  function close(returnFocus = false) {
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (returnFocus) trigger.focus();
  }

  function open() {
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    choices[modes.indexOf(mode)].focus();
  }

  function updateLabels(translated) {
    labels = translated;
    currentIcon.firstElementChild.setAttribute('d', configuration.icons[mode]);
    trigger.setAttribute('aria-label', labels.label + ' · ' + labels[mode]);
    trigger.title = labels.label;
    menu.setAttribute('aria-label', labels.label);
    for (const choice of choices) {
      const value = choice.dataset.mode;
      choice.setAttribute('aria-label', labels[value]);
      choice.setAttribute('aria-pressed', String(value === mode));
      choice.lastElementChild.textContent = labels[value];
    }
  }

  trigger.addEventListener('click', () => menu.hidden ? open() : close());
  container.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !menu.hidden) {
      event.stopPropagation();
      close(true);
    } else if (event.target === trigger && event.key === 'ArrowDown') {
      event.preventDefault();
      open();
    }
  });
  container.addEventListener('focusout', event => {
    if (!container.contains(event.relatedTarget)) close();
  });
  document.addEventListener('pointerdown', event => {
    if (!container.contains(event.target)) close();
  });

  return { updateLabels, get mode() { return mode; } };
}
