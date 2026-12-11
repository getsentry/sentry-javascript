import * as React from 'react';
import { Route, Routes } from 'react-router-dom';
import Home from './Home';

const Projects = () => {
  return (
    <>
      <Routes>
        <Route path="views/:viewId" element={<p id="view">View</p>} />
      </Routes>
      <Home />
    </>
  );
};

export default Projects;
