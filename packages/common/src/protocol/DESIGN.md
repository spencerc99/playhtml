# Version 2 operation protocol schema

This module defines the data contract shared by the version 2 client and room
server. It does not validate, apply, persist, or transport operations.

## State and addresses

`RoomState` keeps the current user-visible values as plain JSON:

```ts
{
  [capability]: {
    [elementId]: value,
  },
}
```

Every operation includes `capability`, `elementId`, and a path relative to that
element's value. The empty path addresses the entire element value. A string
path segment addresses an object property. An `{ itemId }` segment addresses
an array item.

Paths do not contain array indices. An index changes when another operation
inserts or removes an earlier item. A delayed operation that used an index
could therefore update or remove the wrong value. Stable item IDs keep the
same target as the array moves.

`RoomSnapshot.arrays` stores the item IDs for every array in the state. Each
entry identifies an array by its capability, element ID, and stable path, then
lists IDs in the same order as the visible array values. This sidecar keeps
protocol metadata out of application data. The server must persist the item
IDs with the state and return them in every full snapshot. Conversion can
assign IDs to existing array values once, but later loads must retain those
IDs.

A saved room and a snapshot message carry a `PackedSnapshot` instead: the
state, one flat `itemIds` list, and the last mutation IDs. An array's address
is already implied by where the array sits in the state, so only the item IDs
are written. `packSnapshot` walks the state in a fixed order (capabilities,
element IDs and object keys sorted, an array before the arrays inside its
items) and appends each array's item IDs. `unpackSnapshot` walks the same
order, takes as many IDs as each array has items, and rebuilds
`RoomSnapshot.arrays`. It throws when the IDs do not fit the arrays exactly.
The walk sorts keys because the saved column is `jsonb`, which does not keep
key order. Operations are unchanged and still carry addressed `arrays`.

`set` and `insert` can introduce arrays anywhere inside their values. Their
`arrays` field carries identities for every introduced array, using paths
relative to the operation value. Requiring this metadata on the operation lets
the optimistic client and server install the same identities without deriving
them independently. The list is empty when the value contains no arrays.

Rejected alternatives:

- JSON Pointer strings require escaping and do not distinguish object keys
  from array positions. Structured segments are unambiguous on the wire.
- Numeric array path segments are compact but can retarget delayed operations.
- Encoding arrays as keyed objects would expose protocol metadata through the
  existing `setData` API and break array methods used by current sites.
- Keeping array IDs only in server memory would make paths invalid after a
  restart or reconnect.
- Deriving IDs independently from array indices would couple identity to an
  algorithm outside the wire contract and could make optimistic paths differ
  from server paths.

## Operations

`set` replaces the value at its path. An empty path replaces the element's
whole value. Concurrent sets to the same path use server order, so the last
accepted set wins.

`increment` adds `delta` to the number at its path. The apply engine must reject
non-finite deltas and non-numeric targets. Keeping increment distinct from set
lets every accepted increment survive concurrency.

`insert` addresses a container with `path`, then identifies the entry to add:

- Object inserts carry a `key`. The apply engine must reject an occupied key,
  except when it recognizes an idempotent retry of the same operation. Callers
  that need additive map entries must choose globally unique keys.
- Array inserts carry a requested `index` and a globally unique `itemId`. The
  index controls placement, while the ID controls identity. Two clients can
  append at the same index without colliding because their item IDs differ.
  The server applies both in sequence order. If concurrent removals shorten
  the array below the requested index, the apply engine should place the item
  at the end so an accepted additive insert is not lost. Negative,
  non-integer, and unsafe integer indices are invalid.

Using only an array index was rejected because indices are not identities.
Using fractional position strings was also rejected. They require allocation,
normalization, and tie-breaking rules while the server already provides a
total order. A stable ID plus server-ordered numeric placement preserves every
insert with less protocol machinery.

`remove` addresses a container with `path`. It removes an object property by
key or an array entry by stable item ID. It does not remove whatever value
happens to occupy a numeric position. Removing a missing target should be an
idempotent no-op so redelivery is safe.

`delete-element` removes a whole element: its value, every array identity
recorded for it, and its capability map once that map is empty. Its path is
always empty. `remove` cannot do this because its path is relative to an
element, so it can only drop a property inside one. Deleting a missing element
is a no-op for the same redelivery reason. A later root `set` may create the
element again. A room that displays an element shared from another page
cannot delete it; only the page that owns the element can.

The future apply engine should reject traversal through a missing path or a
value of the wrong container type. It should not create implicit objects or
arrays because a malformed operation could otherwise produce valid-looking
state with an unintended shape.

### Values are replaced, never edited

Applying an operation builds the element's next value by copying only the
containers the operation writes into, from the element's root down to its
target. Every other part of the element is shared with the previous value. An
edit therefore costs the size of the containers on its path, not the size of
the element.

This depends on one rule: a value that is in a snapshot is never edited in
place. Code that needs a changed value applies an operation, and code that
hands room data to a page copies it first. Because old and new values share
parts, comparing them can skip anything that is the same object.

## Ordering, retries, and resets

Each client generates a random `clientId` and numbers its operations with a
per-client sequential `mutationId`, following Replicache's lastMutationID
design. The server tracks the highest applied mutation number per client and
ignores anything at or below it, which makes retries and reconnect replays
exactly-once and in-order per client. The `lastMutationIds` map is persisted
with the room state (a restart cannot double-apply a replay) and returned in
every snapshot (a reconnecting client discards confirmed pending operations).
The map is bounded by pruning entries for clients not seen for a retention
window (`LAST_MUTATION_RETENTION_MS`, one day), not by operation count. The
server records when each client last wrote, beside the snapshot rather than in
it, and prunes when it saves. A client with an open connection is never
pruned. Once a client is forgotten the server can no longer tell which of its
operations it already applied, so a client drops any pending operation older
than `PENDING_OPERATION_MAX_AGE_MS` (half the retention window) on reconnect
instead of replaying it. The server tells the sender the `mutationId` of
each operation it accepted so the sender can retire the matching optimistic
operation.

A client's `clientId` is also the id of its websocket connection. The server
reads the sender of an operation from the connection it arrived on, so no
operation names its client. The connection id is kept by the platform with
the socket and is still there after the room wakes from hibernation.

On reconnect the client rebases, also per the Replicache model: it replaces
its authoritative copy with the server snapshot, discards pending operations
confirmed by `lastMutationIds`, and replays the remainder on top. The replay
is invisible to application code.

Adopted from Replicache with modification: Replicache replays named mutator
functions server-side, which lets application code arbitrate conflicts. That
does not transfer here because the room server is generic infrastructure that
cannot run per-site application code. Low-level operations keep the server
generic; the `increment` operation preserves intent for the one case where
replaying a recorded write would lose information. Replicache's cookie-based
minimal diffs were considered and skipped: room snapshots are small (median
room state is under a kilobyte), so full snapshots on reconnect are cheaper
than diff bookkeeping. Its cross-tab pending-mutation persistence is deferred
to a future offline tier.

The server assigns each accepted operation a monotonically increasing
`sequence`. `SequencedOperation` is the broadcast envelope sent to every
connection, including the sender. This is the only conflict order. Client
timestamps, arrival timestamps, and vector clocks are not part of the schema.

Every operation and snapshot also carries a room `generation`. A hard reset
increments the generation. The server rejects pending operations from an
earlier generation so a stale client cannot restore data removed by the reset.

Rejected alternatives:

- Client timestamps can disagree and are not an authority for room order.
- Vector clocks solve peer-to-peer merge ordering that this single-threaded
  room server does not need.
- A protocol without operation IDs cannot distinguish a retry from a second
  intentional operation, which breaks idempotent reconnect replay.

## Messages and reconnects

Every wire message carries the protocol version. Each operation keeps its own
mutation number and gets its own sequence number, so each acceptance,
rejection, and retry is independently observable. Operations travel in
frames, described below, and one frame can hold several of them.

The server sends a full `snapshot` on initial connection and in response to a
`snapshot-request`. The snapshot includes visible state, array identities,
the current sequence, and the room generation. After reconnect,
the client replaces its authoritative copy with this snapshot and resubmits
still-pending operation IDs against that generation. Reconciliation behavior
belongs to the client store, not this schema module.

The server can reject malformed, unauthorized, oversized, stale-generation,
or unsupported-version writes with `operation-rejected`. The optional
`operationId` is absent when a malformed message cannot be associated with an
operation. The human-readable message is for diagnostics; client behavior
should branch on `code`.

### Operation frames

Operations are the messages sent for every edit, so they are the ones with a
short wire form. They travel as a JSON array read by position, called a
frame, instead of an object with field names. A frame holds one or more
operations on one element:

```
client to server           [protocolVersion, generation, firstMutationId, capability, elementId, ...operations]
server to other clients    [protocolVersion, firstSequence, generation, capability, elementId, ...operations]
server to the sender       [protocolVersion, firstSequence, generation, firstMutationId, count]

set               [0, path, value, arrays?]
insert (object)   [1, path, key, value, arrays?]
insert (array)    [2, path, index, itemId, value, arrays?]
remove (object)   [3, path, key]
remove (array)    [4, path, itemId]
increment         [5, path, delta]
delete-element    [6]
```

A path of one object key is written as that key alone. Any other path is a
list in which an object key stays a string and an array item is written
`[itemId]`. `arrays` is `[[path, itemIds], ...]` and is left out when the
value holds no array.

One `setData` call can change several fields, and each changed field is its
own operation. The client sends all the operations it has waiting for one
element in one frame, so a write that changes `x` and `y` is one message,
not two. The client sends its first waiting change right away and then at
most one batch every 50 ms, the same pace as version 1. A `set` that is
still waiting is replaced by a newer `set` to the same path, unless a later
waiting operation on that element depends on its order, so a drag sends its
latest position each interval instead of every step. Waiting `increment`
operations on the same path are added into one under the same rule. Waiting changes are
sent at once when the page is hidden or closed. The operations in a frame have consecutive mutation numbers, and
the server gives them consecutive sequence numbers, so a frame carries only
the first of each. The server applies a frame's operations one after another
without waiting on anything in between, which is what keeps the sequence
numbers consecutive. Each operation is still accepted, skipped as a repeat,
or rejected by itself: a rejected operation gets its own `operation-rejected`
and the others in the frame still apply.

The sender of an operation already holds it, so the server does not send it
back. The sender gets an acknowledgement frame naming which of its mutation
numbers were accepted and the sequence numbers they were given, and applies
its own waiting operations at those points. Everyone else gets the
operations without the sender's client id or mutation numbers, which only
the sender and the server need. The fourth entry tells the two server frames
apart: a capability is a string, a mutation number is a number. If a client
is told about a mutation number it no longer holds, it asks for a snapshot.

A client frame does not name its client either: the server uses the id of
the connection the frame arrived on (see "Ordering, retries, and resets").

Every other message (`snapshot`, `snapshot-request`, `operation-rejected`,
`play-event`, and presence) stays a JSON object, so "is it an array" tells a
frame apart from everything else on the socket. `wire.ts` only moves values
between positions and field names. The receiver validates what a frame
decodes to exactly as it would validate an object, so a short or malformed
frame is rejected the same way. An `operation` sent as an object is refused:
there is one wire form per message. Requests between room servers for shared
elements are not browser traffic and keep the object form.

Rejected alternatives:

- Short field names (`{"t":"o","g":0,...}`) still spend about half the
  message on names and punctuation.
- A binary format would be smaller again but cannot be read in the network
  panel or in server logs, and operation values are arbitrary JSON anyway.
- Keeping the client id in connection state that the server writes was not
  done: that state has a size limit shared with presence and a write to it
  can fail, which would lose track of who is sending. The connection id is
  set when the socket opens and cannot fail that way.
- A table of short numbers standing in for capability and element names
  would shave a few more bytes, but both ends would have to keep the table
  in step across reconnects and hibernation.

Application events travel in a `play-event` message that wraps the
application's own `{ type, eventPayload }`. The wrapper keeps an event named
`operation` or `snapshot` from being read as a protocol message. The server
relays an event to every connection, the sender included, and does nothing
else with it: no sequence number, no persistence, no replay. An event sent
while disconnected is dropped, because it describes a moment and would fire
late. Events are delivered apart from the ordered operation stream, so one
arriving before the first snapshot is harmless.

Presence remains on its existing message contract. Combining durable room
operations and ephemeral presence in one union was rejected because they have
different ordering, persistence, size, and failure semantics.
