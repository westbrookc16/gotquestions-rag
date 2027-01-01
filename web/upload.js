const form = document.querySelector('#uploadForm');
const fileInput = document.querySelector('#file');
const sourceInput = document.querySelector('#source');
const submit = document.querySelector('#send');
const status = document.querySelector('#uploadStatus');

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submit.disabled) return;
  const file = fileInput.files[0];
  if (!file || !/\.md$/i.test(file.name) || file.size > 256 * 1024) {
    status.textContent = 'Choose a Markdown (.md) file up to 256 KiB.';
    return;
  }
  const source = sourceInput.value;
  submit.disabled = true;
  status.textContent = 'Importing ' + file.name + '…';
  try {
    const response = await fetch('/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: file.name, markdown: await file.text(), source }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new Error(result?.error || 'Import failed (HTTP ' + response.status + ').');
    status.textContent = result.status === 'imported'
      ? 'Imported “' + result.title + '”.'
      : '“' + result.title + '” is already indexed with the same content.';
  } catch (error) {
    status.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
