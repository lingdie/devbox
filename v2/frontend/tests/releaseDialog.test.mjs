import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const releaseDialogPath = 'components/dialogs/ReleaseDialog.tsx';

test('release dialog closes before the long release workflow starts', () => {
  const source = fs.readFileSync(path.join(process.cwd(), releaseDialogPath), 'utf8');
  const submitIndex = source.indexOf('const handleSubmit = () => {');
  assert.notEqual(submitIndex, -1, 'release submit handler should exist');

  const submitEndIndex = source.indexOf('const handleReleaseDevbox = useCallback', submitIndex);
  assert.notEqual(submitEndIndex, -1, 'release workflow handler should exist');

  const submitSource = source.slice(submitIndex, submitEndIndex);
  const duplicateIndex = submitSource.indexOf("setTagError(t('tag_already_exists'))");
  const closeIndex = submitSource.indexOf('onClose();');
  const releaseIndex = submitSource.indexOf('void handleReleaseDevbox(isAutoStart);');

  assert.notEqual(duplicateIndex, -1, 'duplicate tag validation should stay before release');
  assert.notEqual(closeIndex, -1, 'release submit should close the dialog');
  assert.notEqual(releaseIndex, -1, 'release workflow should still run after closing');
  assert.ok(duplicateIndex < closeIndex, 'dialog should stay open for duplicate tag validation');
  assert.ok(closeIndex < releaseIndex, 'dialog should close before the long release workflow');
});

test('release success refreshes callers without keeping a second close call', () => {
  const source = fs.readFileSync(path.join(process.cwd(), releaseDialogPath), 'utf8');
  const workflowIndex = source.indexOf('const handleReleaseDevbox = useCallback');
  assert.notEqual(workflowIndex, -1, 'release workflow handler should exist');

  const returnIndex = source.indexOf('return (', workflowIndex);
  assert.notEqual(returnIndex, -1, 'release dialog render block should exist');

  const workflowSource = source.slice(workflowIndex, returnIndex);
  const successToastIndex = workflowSource.indexOf("toast.success(t('submit_release_successful'))");
  const onSuccessIndex = workflowSource.indexOf('onSuccess();', successToastIndex);

  assert.notEqual(successToastIndex, -1, 'release workflow should show success toast');
  assert.notEqual(onSuccessIndex, -1, 'release workflow should refresh callers on success');
  assert.equal(
    workflowSource.includes('onClose();'),
    false,
    'release workflow should not keep the dialog open and close it again on success'
  );
});
