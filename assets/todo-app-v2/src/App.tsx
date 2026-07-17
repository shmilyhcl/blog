import { useTodos } from './hooks/useTodos';
import { TodoInput } from './components/TodoInput';
import { TodoList } from './components/TodoList';
import { FilterBar } from './components/FilterBar';
import './App.css';

function App() {
  const {
    todos,
    filter,
    counts,
    setFilter,
    addTodo,
    toggleTodo,
    deleteTodo,
    clearCompleted,
  } = useTodos();

  return (
    <div className="app">
      <header className="app__header">
        <h1>📝 Todos</h1>
        <p className="app__subtitle">Stay organized, get things done</p>
      </header>

      <main className="app__main">
        <TodoInput onAdd={addTodo} />
        <FilterBar
          filter={filter}
          counts={counts}
          onFilterChange={setFilter}
          onClearCompleted={clearCompleted}
        />
        <TodoList
          todos={todos}
          onToggle={toggleTodo}
          onDelete={deleteTodo}
        />
      </main>

      <footer className="app__footer">
        <small>{counts.active} item{counts.active !== 1 ? 's' : ''} left</small>
      </footer>
    </div>
  );
}

export default App;
