import React from 'react';
import type { Category } from '../types';

interface CategoryBadgeProps {
  category: Category | null;
}

const CategoryBadge: React.FC<CategoryBadgeProps> = ({ category }) => {
  if (!category) return null;

  return (
    <span
      className="category-badge"
      style={{
        backgroundColor: `${category.color}20`,
        color: category.color,
        borderColor: `${category.color}40`,
      }}
    >
      {category.name}
    </span>
  );
};

export default CategoryBadge;
