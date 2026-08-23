import test from 'node:test';
import assert from 'node:assert/strict';
import { ErrorClassifier } from '../../src/infrastructure/project/error-classifier.js';

test('classifies Kotlin compiler failures', () => {
  const result = new ErrorClassifier().classify({ exitCode: 1, stderr: 'e: file:///C:/repo/app/src/Main.kt:42:7 Unresolved reference: foo' });
  assert.equal(result.primary?.category, 'kotlin_compilation');
  assert.equal(result.primary?.line, 42);
  assert.match(result.primary?.message ?? '', /Unresolved reference/);
});

test('classifies Android runtime crashes', () => {
  const result = new ErrorClassifier().classify({ exitCode: 0, stdout: 'FATAL EXCEPTION: main\nCaused by: java.lang.NullPointerException: boom' });
  assert.equal(result.fatal, true);
  assert.equal(result.errors.some((error) => error.category === 'android_runtime'), true);
});
