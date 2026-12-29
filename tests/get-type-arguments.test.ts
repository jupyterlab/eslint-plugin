/*
 * Copyright (c) Jupyter Development Team.
 * Distributed under the terms of the Modified BSD License.
 */

import { RuleTester } from '@typescript-eslint/rule-tester';
import * as path from 'path';
import * as ts from 'typescript';
import pluginActivationArgs from '../src/rules/plugin-activation-args';

// `getTypeArguments` is declared for type references only. TypeScript returns
// `[]` for any other type, but rslint, which runs this plugin on TypeScript 7's
// Go engine, panics, and every later type query in the run fails. The rules get
// a checker that behaves that way, and every call it rejects is recorded here.
// See https://github.com/web-infra-dev/rslint/issues/2708.
const mockNonReferenceCalls: string[] = [];

jest.mock('../src/utils/type-services', () => {
  const actual = jest.requireActual<
    typeof import('../src/utils/type-services')
  >('../src/utils/type-services');
  return {
    ...actual,
    getTypeServices: (...args: Parameters<typeof actual.getTypeServices>) => {
      const services = actual.getTypeServices(...args);
      return {
        ...services,
        checker: services.checker && mockRslintChecker(services.checker)
      };
    }
  };
});

function mockRslintChecker(checker: ts.TypeChecker): ts.TypeChecker {
  let panicked = false;
  return new Proxy(checker, {
    get(target, property) {
      const value = Reflect.get(target, property);
      if (typeof value !== 'function') {
        return value;
      }
      return (...args: unknown[]) => {
        if (panicked) {
          throw new Error(
            'type service session is unusable after an internal panic'
          );
        }
        if (property === 'getTypeArguments') {
          const type = args[0] as ts.Type;
          const isReference =
            !!(type.flags & ts.TypeFlags.Object) &&
            !!((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference);
          if (!isReference) {
            panicked = true;
            mockNonReferenceCalls.push(target.typeToString(type));
            throw new Error(
              'invalid memory address or nil pointer dereference'
            );
          }
        }
        return value.apply(target, args);
      };
    }
  });
}

beforeEach(() => {
  mockNonReferenceCalls.length = 0;
});

afterEach(() => {
  expect(mockNonReferenceCalls).toEqual([]);
});

const ruleTester = new RuleTester({
  languageOptions: {
    parser: require('@typescript-eslint/parser'),
    parserOptions: {
      ecmaVersion: 2020,
      sourceType: 'module',
      projectService: {
        allowDefaultProject: ['tests/*.ts'],
        defaultProject: 'tsconfig.json'
      },
      tsconfigRootDir: path.resolve(__dirname, '..')
    }
  }
});

ruleTester.run(
  'getTypeArguments on non-reference types',
  pluginActivationArgs,
  {
    valid: [
      {
        // A non-generic interface named `IPlugin`, like JupyterLab's
        // `ISettingRegistry.IPlugin`, is not a Lumino plugin.
        filename: 'tests/type-aware-fixture.ts',
        code: `
        import { IDebugger, IDebuggerSidebar } from './fixtures/types';
        namespace ISettingRegistry {
          export interface IPlugin {
            id: string;
            raw: string;
          }
        }
        const settings: ISettingRegistry.IPlugin = {
          id: 'test-extension:plugin',
          raw: '{}'
        };
        const plugin: JupyterFrontEndPlugin<void> = {
          id: 'test-plugin',
          requires: [IDebuggerSidebar],
          activate: (app: JupyterFrontEnd, sidebar: IDebugger.ISidebar) => {}
        };
      `
      }
    ],
    invalid: [
      {
        // A token from an unbuilt package has type `any`, which has no type
        // arguments.
        filename: 'tests/type-aware-fixture.ts',
        code: `
        import { IDebugger, IDebuggerSidebar } from './fixtures/types';
        declare const IUnbuilt: any;
        const plugin: JupyterFrontEndPlugin<void> = {
          id: 'test-plugin',
          requires: [IUnbuilt, IDebuggerSidebar],
          activate: (
            app: JupyterFrontEnd,
            unbuilt: IUnbuiltType,
            sidebar: IDebugger.ISidebar
          ) => {}
        };
      `,
        errors: [
          {
            messageId: 'unresolvableTokenType',
            data: { token: 'IUnbuilt' }
          }
        ]
      }
    ]
  }
);
