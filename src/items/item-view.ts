import type { Item } from './item.entity';

// Callers must explicitly opt in to prices. No entity spread can expose a new private column.
export function itemView(item: Item, prices = false) {
  return {
    id: item.id, itemCode: item.itemCode, name: item.name, unit: item.unit,
    location: item.location, description: item.description,
    minimumStock: item.minimumStock, criticalStock: item.criticalStock,
    ...(prices && { currentListPrice: item.currentListPrice }), isActive: item.isActive, version: item.version,
  };
}
