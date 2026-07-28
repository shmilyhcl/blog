import { useMemo } from 'react';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  horizontalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical } from 'lucide-react';
import type { CityConfig, CardSize } from '../../types/weather';
import CityCard from '../CityCard/CityCard';
import { useAppContext } from '../../context/AppContext';
import styles from './CityList.module.css';

interface SortableCardProps {
  city: CityConfig;
  size: CardSize;
  onRemove: () => void;
  onTogglePin: () => void;
}

function SortableCard({ city, size, onRemove, onTogglePin }: SortableCardProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: city.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  return (
    <div ref={setNodeRef} style={style} className={`${styles.cardWrapper} ${isDragging ? styles.dragging : ''}`}>
      <button className={styles.dragHandle} {...attributes} {...listeners} aria-label="拖拽排序">
        <GripVertical size={18} />
      </button>
      <CityCard city={city} size={size} onRemove={onRemove} onTogglePin={onTogglePin} />
    </div>
  );
}

export default function CityList() {
  const { cities, preferences } = useAppContext();
  const { cities: cityList, removeCity, togglePin, reorderCities } = cities;
  const size = preferences.preferences.cardSize;

  // Sort: pinned first, then original order
  const sortedCities = useMemo(() => {
    const pinned = cityList.filter((c) => c.pinned);
    const unpinned = cityList.filter((c) => !c.pinned);
    return [...pinned, ...unpinned];
  }, [cityList]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      reorderCities(active.id as string, over.id as string);
    }
  };

  if (cityList.length === 0) {
    return (
      <div className={styles.empty}>
        <div className={styles.emptyIcon}>🌤️</div>
        <h3>还没有添加城市</h3>
        <p>在上方搜索框中搜索并添加城市，开始查看天气吧！</p>
      </div>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={handleDragEnd}
    >
      <SortableContext
        items={sortedCities.map((c) => c.id)}
        strategy={horizontalListSortingStrategy}
      >
        <div className={styles.grid}>
          {sortedCities.map((city) => (
            <SortableCard
              key={city.id}
              city={city}
              size={size}
              onRemove={() => removeCity(city.id)}
              onTogglePin={() => togglePin(city.id)}
            />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
}
