import test from 'node:test';
import assert from 'node:assert/strict';
import { nearestPlace } from '../src/tesla.js';

test('plaatsnaam volgt de gemeentegrens, niet het dichtstbijzijnde centrum', () => {
  // Hier ligt het centrum van een buurgemeente dichterbij
  assert.equal(nearestPlace(50.8553, 4.3953), 'Schaarbeek');
  assert.equal(nearestPlace(50.874, 4.388), 'Schaarbeek');
  assert.equal(nearestPlace(51.0543, 3.7174), 'Gent');
  assert.equal(nearestPlace(50.6326, 5.5797), 'Liège');
  assert.equal(nearestPlace(51.4416, 5.4697), 'Eindhoven'); // buiten België: GeoNames
  assert.equal(nearestPlace(null, null), null);
  assert.equal(nearestPlace(40, -30), null);
});
