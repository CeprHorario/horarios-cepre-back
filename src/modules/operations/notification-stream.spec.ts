import { Subject } from 'rxjs';
import type { MessageEvent } from '@nestjs/common';
import { RequestContext } from '@database/schema-manager/request-context';
import { RuntimeConfigService } from '../runtime-config/runtime-config.service';
import { OperationsController } from './operations.controller';

const schema = 'proceso_a';
const routing = { adminSchema: schema, userSchema: schema };
const until = async (ready: () => boolean) => {
  for (let i = 0; i < 100 && !ready(); i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  expect(ready()).toBe(true);
};

function setup(gate: Promise<void> = Promise.resolve()) {
  const context = new RequestContext();
  const changes = new Subject<Record<string, unknown>>();
  // Como en producción: validar la sesión y leer avisos exige el contexto de la petición.
  const guarded = <T>(value: T) => {
    context.require();
    return Promise.resolve(value);
  };
  const service = {
    changes,
    listening: true,
    listenerReady: Promise.resolve(),
    contexts: {
      get: async () => {
        await gate;
        return guarded({
          schema,
          user: { id: 'u1', role: 'monitor' },
          actor: { role: 'monitor', origin: schema },
        });
      },
    },
    notifications: () => guarded({ data: [], total: 0, pending: 0 }),
    streamRecords: (
      _ctx: unknown,
      changed: [number, number][],
      permitted: { id: number; version: number }[],
    ) => {
      permitted.push(...changed.map(([id, version]) => ({ id, version })));
      return guarded(undefined);
    },
  };
  const modules = {
    get: (token: unknown) =>
      token === RequestContext
        ? context
        : token === RuntimeConfigService
          ? {
              getCurrent: () =>
                Promise.resolve({
                  schemaRouting: routing,
                  maintenance: { enabled: false },
                }),
            }
          : { validate: () => guarded(undefined) },
  };
  const controller = new OperationsController(
    service as never,
    modules as never,
  );
  const events: MessageEvent[] = [];
  const state = { completed: false };
  const subscription = context.run({ routing, schema }, () =>
    controller
      .stream({ user: { userId: 'u1', role: 'monitor' } } as never)
      .subscribe({
        next: (event) => events.push(event),
        complete: () => {
          state.completed = true;
        },
      }),
  );
  const types = () => events.map((event) => event.type);
  return { changes, events, state, subscription, types };
}

describe('Stream de notificaciones', () => {
  it('entrega un cambio emitido fuera de la petición sin cerrar el stream', async () => {
    const { changes, events, state, subscription, types } = setup();
    await until(() => types().includes('notifications'));
    // El listener de PostgreSQL emite sin contexto de petición.
    changes.next({ schema, recipientId: '*', origin: '', recordId: 7, version: 2 });
    await until(() => events.length > 1);
    expect(types()).toEqual(['notifications', 'parts-changed']);
    expect(events[1].data).toMatchObject({ records: [{ id: 7, version: 2 }] });
    expect(state.completed).toBe(false);
    subscription.unsubscribe();
    expect(changes.observed).toBe(false);
  });

  it('no queda suscrito si el cliente se va antes de validar su contexto', async () => {
    let open = () => {};
    const { changes, subscription } = setup(
      new Promise<void>((resolve) => {
        open = resolve;
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    subscription.unsubscribe();
    open();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(changes.observed).toBe(false);
  });

  it('cierra los streams al apagar el servicio', async () => {
    const { changes, state, types } = setup();
    await until(() => types().includes('notifications'));
    changes.complete();
    expect(state.completed).toBe(true);
  });
});
