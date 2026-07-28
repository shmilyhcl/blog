import React from 'react';
import '../App.css';

interface HeaderProps {
  onAddTask: () => void;
  taskCount: number;
}

const Header: React.FC<HeaderProps> = ({ onAddTask, taskCount }) => {
  return (
    <header className="app-header">
      <div className="header-left">
        <h1 className="app-title">📋 TodoList</h1>
        <span className="task-count">{taskCount} 个任务</span>
      </div>
      <button className="btn btn-primary add-task-btn" onClick={onAddTask}>
        + 新建任务
      </button>
    </header>
  );
};

export default Header;
