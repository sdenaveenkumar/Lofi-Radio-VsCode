/**
 * @fileoverview VS Code integration test suite for Lofi Radio (ES Modules).
 */

import assert from 'node:assert/strict';
import * as vscode from 'vscode';

suite('Lofi Radio Extension Test Suite', () => {
    test('Registers all expected Lofi Radio commands', async () => {
        const allCommands = await vscode.commands.getCommands(true);
        const expected = [
            'lofi-radio.togglePlay',
            'lofi-radio.showMenu',
            'lofi-radio.selectStation',
            'lofi-radio.setVolume',
            'lofi-radio.toggleMute',
            'lofi-radio.setSleepTimer',
        ];

        for (const commandId of expected) {
            assert.ok(
                allCommands.includes(commandId),
                `Expected command "${commandId}" to be registered`
            );
        }
    });
});
